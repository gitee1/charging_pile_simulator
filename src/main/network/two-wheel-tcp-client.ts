import { EventEmitter } from 'node:events'
import { Socket } from 'node:net'

import {
  encodeTwoWheelFrame,
  type DecodedTwoWheelFrame,
} from '../../core/protocol/two-wheel-frame'
import {
  TWO_WHEEL_COMMAND_NAMES,
  TwoWheelCommand,
  twoWheelHeartbeatCodec,
  twoWheelHeartbeatResponseCodec,
  twoWheelLoginCodec,
  twoWheelLoginResponseCodec,
  twoWheelTimeRequestCodec,
  type TwoWheelLogin,
} from '../../core/protocol/two-wheel-messages'
import { TwoWheelStreamDecoder } from '../../core/protocol/two-wheel-stream-decoder'

export type TwoWheelTcpClientState = 'disconnected' | 'connecting' | 'authenticating' | 'online' | 'recovering'

export interface TwoWheelTcpClientOptions {
  readonly host: string
  readonly port: number
  readonly pileCode: string
  readonly moduleId: string
  readonly hardwareVersion: string
  readonly softwareId: string
  readonly softwareVersion: number
  readonly simNumber: string
  readonly signal?: number
  readonly loginTimeoutMs?: number
  readonly heartbeatIntervalMs?: number
  readonly reconnectDelaysMs?: readonly number[]
  readonly now?: () => number
}

export interface TwoWheelProtocolFrameEvent {
  readonly at: number
  readonly direction: 'rx' | 'tx'
  readonly rawHex: string
  readonly command?: number
  readonly sessionIdHex?: string
  readonly error?: string
}

export interface TwoWheelTransport extends Pick<EventEmitter, 'on' | 'off'> {
  readonly protocolFrameEvents?: boolean
  readonly state?: TwoWheelTcpClientState
  start(signal?: AbortSignal): Promise<void>
  stop(signal?: AbortSignal): Promise<void>
  sendActive(command: number, data: Buffer, signal?: AbortSignal): Promise<void>
  sendResponse(command: number, data: Buffer, sessionId: Buffer, signal?: AbortSignal): Promise<void>
  setHeartbeatIntervalSeconds?(seconds: number): void
}

interface SocketListeners {
  readonly connect: () => void
  readonly data: (chunk: Buffer) => void
  readonly error: (error: Error) => void
  readonly end: () => void
  readonly close: () => void
}

const ZERO_SESSION_ID = Buffer.alloc(6)
const TWO_WHEEL_TIME_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1_000

export class TwoWheelTcpClient extends EventEmitter implements TwoWheelTransport {
  readonly protocolFrameEvents = true
  private socket?: Socket
  private socketListeners?: SocketListeners
  private decoder = new TwoWheelStreamDecoder()
  private loginTimer?: ReturnType<typeof setTimeout>
  private heartbeatTimer?: ReturnType<typeof setTimeout>
  private timeSyncTimer?: ReturnType<typeof setTimeout>
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private reconnectIndex = 0
  private loginAttempts = 0
  private heartbeatWaiting = false
  private heartbeatMisses = 0
  private stopped = true
  private startFlight?: Promise<void>
  private startResolve?: () => void
  private startReject?: (error: Error) => void
  private connectionGeneration = 0
  private connectionIsRecovery = false
  private lifecycle = new AbortController()
  private connectionLifecycle = new AbortController()
  private _state: TwoWheelTcpClientState = 'disconnected'
  private readonly now: () => number
  private heartbeatIntervalMs: number
  private readonly reconnectDelaysMs: readonly number[]

  constructor(readonly options: TwoWheelTcpClientOptions) {
    super()
    this.now = options.now ?? Date.now
    const loginTimeoutMs = options.loginTimeoutMs ?? 10_000
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 10_000
    this.reconnectDelaysMs = options.reconnectDelaysMs ?? [1_000, 2_000, 5_000, 10_000, 30_000]
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) throw new RangeError('Two-wheel TCP port must be from 1 to 65535')
    if (!Number.isSafeInteger(loginTimeoutMs) || loginTimeoutMs < 1) throw new RangeError('Two-wheel login timeout must be positive')
    if (!Number.isSafeInteger(this.heartbeatIntervalMs) || this.heartbeatIntervalMs < 1) throw new RangeError('Two-wheel heartbeat interval must be positive')
    if (this.reconnectDelaysMs.some((delay) => !Number.isSafeInteger(delay) || delay < 0)) throw new RangeError('Two-wheel reconnect delays must be non-negative integers')
  }

  get state(): TwoWheelTcpClientState { return this._state }

  start(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error('Two-wheel TCP startup aborted'))
    if (this.startFlight) return this.startFlight
    if (this._state === 'online') return Promise.resolve()
    if (!this.stopped) return Promise.reject(new Error('Two-wheel TCP startup is already active'))
    this.stopped = false
    this.lifecycle = new AbortController()
    const flight = new Promise<void>((resolve, reject) => {
      this.startResolve = resolve
      this.startReject = reject
      this.connect(false)
    })
    this.startFlight = flight
    const onAbort = (): void => { void this.stop() }
    signal?.addEventListener('abort', onAbort, { once: true })
    void flight.then(
      () => signal?.removeEventListener('abort', onAbort),
      () => signal?.removeEventListener('abort', onAbort),
    ).finally(() => {
      if (this.startFlight === flight) this.startFlight = undefined
    }).catch(() => undefined)
    return flight
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.lifecycle.abort()
    this.connectionLifecycle.abort()
    this.clearTimers()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    const socket = this.socket
    this.socket = undefined
    if (socket && !socket.destroyed) {
      await new Promise<void>((resolve) => {
        socket.once('close', resolve)
        this.detachSocket(socket)
        socket.destroy()
      })
    } else if (socket) this.detachSocket(socket)
    this.setState('disconnected')
    this.rejectStartup(new Error('Two-wheel TCP client stopped'))
  }

  sendActive(command: number, data: Buffer, signal?: AbortSignal): Promise<void> {
    return this.send(command, data, ZERO_SESSION_ID, signal)
  }

  sendResponse(command: number, data: Buffer, sessionId: Buffer, signal?: AbortSignal): Promise<void> {
    return this.send(command, data, sessionId, signal)
  }

  setHeartbeatIntervalSeconds(seconds: number): void {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 0xffff) throw new RangeError('Two-wheel heartbeat interval must be from 1 to 65535 seconds')
    this.heartbeatIntervalMs = seconds * 1_000
    if (this._state === 'online' && this.socket) this.scheduleHeartbeat(this.socket, this.connectionGeneration)
  }

  private connect(recovery: boolean): void {
    if (this.stopped) return
    this.clearTimers()
    this.decoder.reset()
    this.loginAttempts = 0
    this.heartbeatWaiting = false
    this.heartbeatMisses = 0
    this.connectionLifecycle.abort()
    this.connectionLifecycle = new AbortController()
    const generation = ++this.connectionGeneration
    const socket = new Socket()
    this.connectionIsRecovery = recovery
    this.socket = socket
    this.setState(recovery ? 'recovering' : 'connecting')
    const listeners: SocketListeners = {
      connect: () => void this.authenticate(socket, generation),
      data: (chunk) => this.onData(socket, generation, chunk),
      error: (error) => this.onSocketFailure(socket, error),
      end: () => this.onSocketEnd(socket),
      close: () => this.onSocketClose(socket),
    }
    this.socketListeners = listeners
    socket.on('connect', listeners.connect)
    socket.on('data', listeners.data)
    socket.on('error', listeners.error)
    socket.on('end', listeners.end)
    socket.on('close', listeners.close)
    socket.connect(this.options.port, this.options.host)
  }

  private async authenticate(socket: Socket, generation: number): Promise<void> {
    if (!this.isCurrent(socket, generation)) return
    this.setState('authenticating')
    this.loginAttempts = 0
    const login: TwoWheelLogin = {
      mainboardId: this.options.pileCode,
      hardwareVersion: this.options.hardwareVersion,
      softwareId: this.options.softwareId,
      softwareVersion: this.options.softwareVersion,
      moduleId: this.options.moduleId,
      simNumber: this.options.simNumber,
      signal: this.options.signal ?? 31,
    }
    await this.sendLogin(socket, generation, login)
  }

  private async sendLogin(socket: Socket, generation: number, login: TwoWheelLogin): Promise<void> {
    if (!this.isCurrent(socket, generation) || this._state !== 'authenticating') return
    this.loginAttempts += 1
    try {
      await this.send(TwoWheelCommand.LOGIN_REQUEST, twoWheelLoginCodec.encode(login), ZERO_SESSION_ID)
      this.loginTimer = setTimeout(() => { void this.sendLogin(socket, generation, login) }, this.loginAttempts < 10 ? 3_000 : 5_000)
      this.unref(this.loginTimer)
    } catch (error) {
      this.failAuthentication(asError(error))
    }
  }

  private onData(socket: Socket, generation: number, chunk: Buffer): void {
    if (!this.isCurrent(socket, generation)) return
    for (const result of this.decoder.push(chunk)) {
      if (!result.ok) {
        this.emitProtocolFrame({ direction: 'rx', raw: result.candidate, error: result.error.code })
        this.emit('protocolError', result.error)
        this.recover(new Error(`Malformed two-wheel frame: ${result.error.code}`))
        return
      }
      this.emitProtocolFrame({ direction: 'rx', raw: result.wire, command: result.frame.command, sessionId: result.frame.sessionId })
      this.handleFrame(result.frame, socket, generation)
    }
  }

  private handleFrame(frame: DecodedTwoWheelFrame, socket: Socket, generation: number): void {
    if (this._state === 'authenticating' && frame.command === TwoWheelCommand.LOGIN_RESPONSE) {
      try {
        if (!frame.sessionId.equals(ZERO_SESSION_ID)) throw new Error('Two-wheel login response SESSION_ID does not echo the login request')
        const response = twoWheelLoginResponseCodec.decode(frame.data)
        if (response.result !== 0) throw new Error('Two-wheel login rejected by platform')
      } catch (error) {
        this.failAuthentication(asError(error))
        return
      }
      this.clearLoginTimer()
      this.reconnectIndex = 0
      this.setState('online')
      this.resolveStartup()
      this.emit('online')
      this.scheduleHeartbeat(socket, generation)
      this.scheduleTimeSync(socket, generation)
      return
    }
    if (this._state !== 'online') return
    if (frame.command === TwoWheelCommand.HEARTBEAT_RESPONSE) {
      if (!this.heartbeatWaiting || !frame.sessionId.equals(ZERO_SESSION_ID)) return
      try {
        twoWheelHeartbeatResponseCodec.decode(frame.data)
      } catch (error) {
        this.recover(asError(error))
        return
      }
      this.clearHeartbeat()
      return
    }
    this.emit('frame', frame)
  }

  private scheduleHeartbeat(socket: Socket, generation: number): void {
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer)
    this.heartbeatTimer = setTimeout(() => {
      if (!this.isCurrent(socket, generation) || this._state !== 'online') return
      this.heartbeatTimer = undefined
      if (this.heartbeatWaiting) {
        this.heartbeatMisses += 1
        if (this.heartbeatMisses >= 3) {
          this.recover(new Error('连续 3 次未收到两轮心跳应答'))
          return
        }
        this.scheduleHeartbeat(socket, generation)
        return
      }
      this.heartbeatWaiting = true
      void this.sendActive(TwoWheelCommand.HEARTBEAT, twoWheelHeartbeatCodec.encode({
        mainboardId: this.options.pileCode,
        moduleId: this.options.moduleId,
        signal: this.options.signal ?? 31,
      })).then(() => this.scheduleHeartbeat(socket, generation)).catch((error) => this.recover(asError(error)))
    }, this.heartbeatIntervalMs)
    this.unref(this.heartbeatTimer)
  }

  private clearHeartbeat(): void {
    this.heartbeatWaiting = false
    this.heartbeatMisses = 0
    this.emit('heartbeat', { at: this.now() })
  }

  private scheduleTimeSync(socket: Socket, generation: number): void {
    if (this.timeSyncTimer) clearTimeout(this.timeSyncTimer)
    this.timeSyncTimer = setTimeout(() => {
      if (!this.isCurrent(socket, generation) || this._state !== 'online') return
      this.timeSyncTimer = undefined
      void this.sendActive(TwoWheelCommand.TIME_REQUEST, twoWheelTimeRequestCodec.encode({ time: formatTwoWheelTime(this.now()) }))
        .then(() => this.scheduleTimeSync(socket, generation))
        .catch((error) => this.recover(asError(error)))
    }, TWO_WHEEL_TIME_SYNC_INTERVAL_MS)
    this.unref(this.timeSyncTimer)
  }

  private async send(command: number, data: Buffer, sessionId: Buffer, signal?: AbortSignal): Promise<void> {
    if (!Buffer.isBuffer(sessionId) || sessionId.length !== 6) throw new Error('Two-wheel SESSION_ID must be 6 bytes')
    const connectionSignal = this.connectionLifecycle.signal
    if (signal?.aborted || this.lifecycle.signal.aborted || connectionSignal.aborted) throw new Error('Two-wheel write aborted')
    const socket = this.socket
    if (!socket || socket.destroyed || (this._state !== 'online' && command !== TwoWheelCommand.LOGIN_REQUEST)) throw new Error('Two-wheel TCP client is not writable')
    const wire = encodeTwoWheelFrame({ command, sessionId, data })
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (error?: Error): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        this.lifecycle.signal.removeEventListener('abort', onAbort)
        connectionSignal.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else {
          this.emitProtocolFrame({ direction: 'tx', raw: wire, command, sessionId })
          resolve()
        }
      }
      const onAbort = (): void => settle(new Error('Two-wheel write aborted'))
      signal?.addEventListener('abort', onAbort, { once: true })
      this.lifecycle.signal.addEventListener('abort', onAbort, { once: true })
      connectionSignal.addEventListener('abort', onAbort, { once: true })
      socket.write(wire, (error) => settle(error ?? undefined))
    })
  }

  private failAuthentication(error: Error): void {
    this.clearLoginTimer()
    if (this.reconnectDelaysMs.length === 0) {
      this.failTerminalStartup(error)
      return
    }
    this.emit('recovering', error)
    this.terminateSocket(this.socket)
    this.scheduleReconnect(error)
  }

  private onSocketFailure(socket: Socket, error: Error): void {
    if (!this.isCurrent(socket, this.connectionGeneration)) return
    this.emit('networkError', error)
    this.handleSocketTermination(socket, error)
  }

  private onSocketEnd(socket: Socket): void { this.handleSocketTermination(socket, new Error('Two-wheel TCP connection ended')) }

  private onSocketClose(socket: Socket): void { this.handleSocketTermination(socket, new Error('Two-wheel TCP connection closed')) }

  private handleSocketTermination(socket: Socket, error: Error): void {
    if (!this.isCurrent(socket, this.connectionGeneration)) return
    const canRecover = this._state === 'online' || this.connectionIsRecovery || this.reconnectDelaysMs.length > 0
    this.terminateSocket(socket)
    if (!canRecover) {
      this.failTerminalStartup(error)
      return
    }
    this.emit('recovering', error)
    this.scheduleReconnect(error)
  }

  private recover(error: Error): void {
    const socket = this.socket
    if (!socket || this.stopped) return
    this.terminateSocket(socket)
    this.emit('recovering', error)
    this.scheduleReconnect(error)
  }

  private scheduleReconnect(error: Error): void {
    if (this.stopped) return
    const delay = this.reconnectDelaysMs[Math.min(this.reconnectIndex, this.reconnectDelaysMs.length - 1)]
    if (delay === undefined) {
      this.failTerminalStartup(error)
      return
    }
    this.reconnectIndex += 1
    this.setState('recovering')
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.connect(true)
    }, delay)
    this.unref(this.reconnectTimer)
  }

  private failTerminalStartup(error: Error): void {
    this.stopped = true
    this.clearTimers()
    this.setState('disconnected')
    this.rejectStartup(error)
  }

  private terminateSocket(socket: Socket | undefined): void {
    if (!socket) return
    if (this.socket === socket) this.socket = undefined
    this.detachSocket(socket)
    if (!socket.destroyed) socket.destroy()
  }

  private detachSocket(socket: Socket): void {
    const listeners = this.socketListeners
    if (!listeners) return
    socket.off('connect', listeners.connect)
    socket.off('data', listeners.data)
    socket.off('error', listeners.error)
    socket.off('end', listeners.end)
    socket.off('close', listeners.close)
    if (this.socket === socket) this.socketListeners = undefined
  }

  private clearTimers(): void {
    this.clearLoginTimer()
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer)
    if (this.timeSyncTimer) clearTimeout(this.timeSyncTimer)
    this.loginTimer = undefined
    this.heartbeatTimer = undefined
    this.timeSyncTimer = undefined
    this.heartbeatWaiting = false
    this.heartbeatMisses = 0
  }

  private clearLoginTimer(): void {
    if (this.loginTimer) clearTimeout(this.loginTimer)
    this.loginTimer = undefined
  }

  private isCurrent(socket: Socket, generation: number): boolean {
    return !this.stopped && this.socket === socket && this.connectionGeneration === generation
  }

  private setState(state: TwoWheelTcpClientState): void {
    if (this._state === state) return
    this._state = state
    this.emit('state', state)
  }

  private resolveStartup(): void { this.startResolve?.(); this.startResolve = undefined; this.startReject = undefined }

  private rejectStartup(error: Error): void { this.startReject?.(error); this.startResolve = undefined; this.startReject = undefined }

  private emitProtocolFrame(input: { readonly direction: 'rx' | 'tx'; readonly raw: Buffer; readonly command?: number; readonly sessionId?: Buffer; readonly error?: string }): void {
    const event: TwoWheelProtocolFrameEvent = Object.freeze({
      at: this.now(), direction: input.direction, rawHex: input.raw.toString('hex'),
      command: input.command, sessionIdHex: input.sessionId?.toString('hex'), error: input.error,
    })
    this.emit('protocolFrame', event)
  }

  private unref(timer: ReturnType<typeof setTimeout>): void {
    const candidate = timer as unknown as { unref?: () => void }
    candidate.unref?.()
  }
}

export function twoWheelCommandName(command: number | undefined): string {
  return command === undefined ? 'UNKNOWN' : TWO_WHEEL_COMMAND_NAMES[command] ?? `0x${command.toString(16).padStart(2, '0').toUpperCase()}`
}

function asError(error: unknown): Error { return error instanceof Error ? error : new Error(String(error)) }

function formatTwoWheelTime(timestamp: number): string {
  const date = new Date(timestamp)
  const parts = [date.getFullYear() % 100, date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()]
  return parts.map((part) => String(part).padStart(2, '0')).join('')
}
