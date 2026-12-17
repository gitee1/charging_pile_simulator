import { EventEmitter } from 'node:events'
import { Socket } from 'node:net'

import { decodeFrame, encodeFrame, type DecodedFrame } from '../../core/protocol/frame'
import {
  heartbeatRequestCodec,
  heartbeatResponseCodec,
  codecMap,
  createGunCount,
  loginRequestCodec,
  loginResponseCodec,
  MessageType,
  type GunCode,
  type PileCode,
} from '../../core/protocol/messages'
import { FrameStreamDecoder } from '../../core/protocol/stream-decoder'
import {
  TransportFaultAdapter,
  type TransportFault,
  type TransportFaultProvider,
  type TransportWriteContext,
} from '../runtime/scenario-runner'

export type TcpClientState =
  | 'disconnected'
  | 'connecting'
  | 'authenticating'
  | 'online'
  | 'recovering'

export interface TcpClientOptions {
  readonly host: string
  readonly port: number
  readonly pileCode: PileCode
  readonly pileType: 'AC' | 'DC'
  readonly gunCodes: readonly GunCode[]
  readonly heartbeatIntervalMs?: number
  readonly loginTimeoutMs?: number
  readonly reconnectDelaysMs?: readonly number[]
  readonly gunStatus?: (gunCode: GunCode) => 0 | 1
  readonly reconnectScheduler?: ReconnectScheduler
}

export interface ReconnectScheduler {
  set(callback: () => void, delayMs: number): unknown
  clear(handle: unknown): void
}

export interface TcpProtocolFrameEvent {
  readonly at: number
  readonly direction: 'rx' | 'tx'
  readonly rawHex: string
  readonly type?: number
  readonly sequence?: number
  readonly crc: 'valid' | 'invalid' | 'not-checked'
  readonly pileCode?: PileCode
  readonly gunCode?: GunCode
  readonly error?: string
}

interface OutstandingHeartbeat {
  readonly sequence: number
  missed: number
}

interface SocketListeners {
  readonly connect: () => void
  readonly data: (chunk: Buffer) => void
  readonly error: (error: Error) => void
  readonly end: () => void
  readonly close: () => void
}

export class ActiveSequence {
  private value = 0

  take(): number {
    const current = this.value
    this.value = (this.value + 1) & 0xffff
    return current
  }

  reset(value = 0): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
      throw new RangeError('Active sequence must be an unsigned 16-bit integer')
    }
    this.value = value
  }
}

export class TcpClient extends EventEmitter {
  readonly protocolFrameEvents = true
  private socket?: Socket
  private decoder = new FrameStreamDecoder()
  private readonly sequence = new ActiveSequence()
  private loginSequence?: number
  private loginTimer?: ReturnType<typeof setTimeout>
  private heartbeatTimers = new Map<GunCode, ReturnType<typeof setTimeout>>()
  private readonly outstanding = new Map<GunCode, OutstandingHeartbeat>()
  private reconnectTimer?: unknown
  private reconnectIndex = 0
  private stopped = true
  private startResolve?: () => void
  private startReject?: (error: Error) => void
  private startFlight?: Promise<void>
  private postLoginRecovery?: (signal: AbortSignal) => Promise<void>
  private loginCompletion?: Promise<void>
  private connectionGeneration = 0
  private lifecycle = new AbortController()
  private connectionLifecycle = new AbortController()
  private socketListeners?: SocketListeners
  private connectionIsRecovery = false
  private transportFaultProvider?: TransportFaultProvider
  private readonly heartbeatIntervalMs: number
  private readonly loginTimeoutMs: number
  private readonly reconnectDelaysMs: readonly number[]
  private readonly reconnectScheduler: ReconnectScheduler
  private _state: TcpClientState = 'disconnected'
  private wireFaultAdapter?: TransportFaultAdapter

  constructor(readonly options: TcpClientOptions) {
    super()
    if (options.gunCodes.length < 1 || options.gunCodes.length > 8) {
      throw new RangeError('A pile must have from one to eight guns')
    }
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 10_000
    this.loginTimeoutMs = options.loginTimeoutMs ?? 10_000
    this.reconnectDelaysMs = options.reconnectDelaysMs ?? [1_000, 2_000, 5_000, 10_000, 30_000]
    this.reconnectScheduler = options.reconnectScheduler ?? {
      set: (callback, delayMs) => setTimeout(callback, delayMs),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    }
  }

  get state(): TcpClientState {
    return this._state
  }

  get outstandingHeartbeatCount(): number {
    return this.outstanding.size
  }

  get heartbeatPeriodMs(): number {
    return this.heartbeatIntervalMs
  }

  start(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error('TCP client startup aborted'))
    if (this.startFlight) return this.startFlight
    if (this._state === 'online') return Promise.resolve()
    if (!this.stopped) return Promise.reject(new Error('TCP client startup is already active'))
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
      () => {
        signal?.removeEventListener('abort', onAbort)
        if (this.startFlight === flight) this.startFlight = undefined
      },
      () => {
        signal?.removeEventListener('abort', onAbort)
        if (this.startFlight === flight) this.startFlight = undefined
      },
    )
    return flight
  }

  setPostLoginRecovery(recovery: (signal: AbortSignal) => Promise<void>): void {
    this.postLoginRecovery = recovery
  }

  setTransportFaultProvider(provider: TransportFaultProvider): void {
    this.transportFaultProvider = provider
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.wireFaultAdapter?.close(new Error('TCP client stopped'))
    this.wireFaultAdapter = undefined
    this.lifecycle.abort()
    this.connectionLifecycle.abort()
    this.clearTimers()
    this.outstanding.clear()
    const socket = this.socket
    this.socket = undefined
    if (socket && !socket.destroyed) {
      await new Promise<void>((resolve) => {
        socket.once('close', resolve)
        this.detachSocket(socket)
        socket.destroy()
      })
    } else if (socket) {
      this.detachSocket(socket)
    }
    this.setState('disconnected')
    this.rejectStartup(new Error('TCP client stopped'))
  }

  writeActive(type: number, body: Buffer, signal?: AbortSignal, fault?: TransportFault, context?: TransportWriteContext): Promise<number> {
    const sequence = this.nextSequence()
    return this.write(sequence, type, body, signal, fault, context).then(() => sequence)
  }

  async writeActiveBatch(
    requests: readonly { readonly type: number; readonly body: Buffer; readonly context: TransportWriteContext }[],
    signal?: AbortSignal,
    fault?: TransportFault,
  ): Promise<readonly number[]> {
    if (requests.length < 2) throw new RangeError('An active write batch requires at least two messages')
    const connectionSignal = this.connectionLifecycle.signal
    if (signal?.aborted || this.lifecycle.signal.aborted || connectionSignal.aborted)
      throw new Error('Write aborted')
    const socket = this.socket
    if (!socket || socket.destroyed || this._state !== 'online') throw new Error('TCP client is not writable')
    const sequences = requests.map(() => this.nextSequence())
    const frames = requests.map((request, index) => ({
      wire: encodeFrame({ sequence: sequences[index], encryption: 0, type: request.type, body: request.body }),
      context: { ...request.context, sequence: sequences[index] },
    }))
    const adapter = this.wireFaultAdapter
    if (!adapter) throw new Error('TCP wire adapter is unavailable')
    await Promise.all(adapter.sendBatch(frames, fault, signal))
    return sequences
  }

  writeResponse(sequence: number, type: number, body: Buffer, signal?: AbortSignal, fault?: TransportFault, context?: TransportWriteContext): Promise<void> {
    return this.write(sequence, type, body, signal, fault, context)
  }

  private connect(recovery: boolean): void {
    if (this.stopped) return
    this.clearConnectionTimers()
    this.decoder = new FrameStreamDecoder()
    this.sequence.reset()
    this.loginSequence = undefined
    this.outstanding.clear()
    this.connectionLifecycle.abort()
    this.connectionLifecycle = new AbortController()
    const generation = ++this.connectionGeneration
    const socket = new Socket()
    this.wireFaultAdapter?.close(new Error('TCP connection replaced'))
    this.wireFaultAdapter = new TransportFaultAdapter((chunk, signal, context) =>
      this.writeWireChunk(socket, generation, chunk, signal, context))
    this.connectionIsRecovery = recovery
    this.setState(recovery ? 'recovering' : 'connecting')
    this.socket = socket
    const listeners: SocketListeners = {
      connect: () => void this.authenticate(socket),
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

  private async authenticate(socket: Socket): Promise<void> {
    if (this.socket !== socket || socket.destroyed || this.stopped) return
    this.setState('authenticating')
    const sequence = this.nextSequence()
    this.loginSequence = sequence
    this.loginTimer = setTimeout(
      () => this.failAuthentication(new Error('Login timeout')),
      this.loginTimeoutMs,
    )
    try {
      await this.write(
        sequence,
        MessageType.LOGIN_REQUEST,
        loginRequestCodec.encode({
          pileCode: this.options.pileCode,
          pileType: this.options.pileType === 'DC' ? 0 : 1,
          gunCount: createGunCount(this.options.gunCodes.length),
          protocolVersion: 0x10,
          programVersion: 'SIM10000',
          networkType: 0,
          sim: '00000000000000000000',
          carrier: 0,
        }),
      )
    } catch (error) {
      this.failAuthentication(asError(error))
    }
  }

  private onData(socket: Socket, generation: number, chunk: Buffer): void {
    if (this.socket !== socket) return
    for (const result of this.decoder.push(chunk)) {
      if (!result.ok) {
        const raw = result.candidate ?? result.discarded
        this.emitProtocolFrame({
          direction: 'rx', raw,
          crc: result.error.code === 'CRC_MISMATCH' ? 'invalid' : 'not-checked',
          error: result.error.code,
          sequence: raw.length >= 4 ? raw.readUInt16LE(2) : undefined,
          type: raw.length >= 6 ? raw[5] : undefined,
        })
        this.emitObservers('protocolError', result.error)
        this.recover(new Error(`Malformed platform frame: ${result.error.code}`))
        return
      }
      this.emitProtocolFrame({
        direction: 'rx', raw: result.wire, crc: 'valid',
        sequence: result.frame.sequence, type: result.frame.type, body: result.frame.body,
      })
      this.handleFrame(result.frame, socket, generation)
    }
  }

  private handleFrame(frame: DecodedFrame, socket: Socket, generation: number): void {
    if (this._state === 'authenticating' && frame.type === MessageType.LOGIN_RESPONSE) {
      let response
      try {
        response = loginResponseCodec.decode(frame.body)
      } catch (error) {
        this.failAuthentication(asError(error))
        return
      }
      if (frame.sequence !== this.loginSequence || response.pileCode !== this.options.pileCode) {
        this.failAuthentication(new Error('Login response identity mismatch'))
        return
      }
      if (response.result !== 0) {
        this.failAuthentication(new Error('Login rejected by platform'))
        return
      }
      if (this.loginTimer) clearTimeout(this.loginTimer)
      this.loginTimer = undefined
      this.reconnectIndex = 0
      const signal = this.connectionLifecycle.signal
      const completion = Promise.resolve().then(() => this.finishLogin(socket, generation, signal))
      this.loginCompletion = completion
      void completion.finally(() => {
        if (this.loginCompletion === completion) this.loginCompletion = undefined
      }).catch(() => undefined)
      this.setState('online')
      return
    }
    if (this._state !== 'online') return
    if (frame.type === MessageType.HEARTBEAT_RESPONSE) {
      try {
        const response = heartbeatResponseCodec.decode(frame.body)
        const pending = this.outstanding.get(response.gunCode)
        if (
          response.pileCode === this.options.pileCode &&
          pending?.sequence === frame.sequence
        ) {
          this.outstanding.delete(response.gunCode)
        } else {
          this.emitObservers('protocolError', new Error('Heartbeat response identity mismatch'))
        }
      } catch (error) {
        this.emitObservers('protocolError', error)
      }
      return
    }
    this.emitObservers('frame', frame)
  }

  private async finishLogin(socket: Socket, generation: number, signal: AbortSignal): Promise<void> {
    if (!this.isCurrentConnection(socket, generation, signal) || this._state !== 'online') return
    try {
      await this.postLoginRecovery?.(signal)
    } catch (error) {
      if (!this.isCurrentConnection(socket, generation, signal)) return
      this.recover(asError(error))
      return
    }
    if (!this.isCurrentConnection(socket, generation, signal) || this._state !== 'online') return
    this.resolveStartup()
    this.emitObservers('online')
    for (const gunCode of this.options.gunCodes) void this.heartbeat(gunCode)
  }

  private isCurrentConnection(socket: Socket, generation: number, signal: AbortSignal): boolean {
    return !this.stopped && !signal.aborted && this.socket === socket && this.connectionGeneration === generation
  }

  private async heartbeat(gunCode: GunCode): Promise<void> {
    if (this._state !== 'online' || this.stopped) return
    const pending = this.outstanding.get(gunCode)
    if (pending) {
      pending.missed += 1
      if (pending.missed >= 3) {
        this.recover(new Error(`Three heartbeat responses missed for gun ${gunCode}`))
        return
      }
    }
    try {
      const sequence = await this.writeActive(
        MessageType.HEARTBEAT_REQUEST,
        heartbeatRequestCodec.encode({
          pileCode: this.options.pileCode,
          gunCode,
          gunStatus: this.options.gunStatus?.(gunCode) ?? 0,
        }),
      )
      this.outstanding.set(gunCode, { sequence, missed: pending?.missed ?? 0 })
      const timer = setTimeout(() => void this.heartbeat(gunCode), this.heartbeatIntervalMs)
      this.heartbeatTimers.set(gunCode, timer)
    } catch (error) {
      this.recover(asError(error))
    }
  }

  private write(
    sequence: number,
    type: number,
    body: Buffer,
    signal?: AbortSignal,
    fault?: TransportFault,
    suppliedContext?: TransportWriteContext,
  ): Promise<void> {
    const connectionSignal = this.connectionLifecycle.signal
    if (signal?.aborted || this.lifecycle.signal.aborted || connectionSignal.aborted) {
      return Promise.reject(new Error('Write aborted'))
    }
    const socket = this.socket
    if (!socket || socket.destroyed || (this._state !== 'online' && type !== MessageType.LOGIN_REQUEST)) {
      return Promise.reject(new Error('TCP client is not writable'))
    }
    const wire = encodeFrame({ sequence, encryption: 0, type, body })
    const identity = decodeFrameIdentity(type, body)
    const context: TransportWriteContext = {
      pileId: suppliedContext?.pileId ?? identity.pileCode ?? this.options.pileCode,
      gunId: suppliedContext?.gunId ?? identity.gunCode ?? this.options.gunCodes[0],
      type: suppliedContext?.type ?? type,
      role: suppliedContext?.role ?? 'ACTIVE',
      sequence,
    }
    const adapter = this.wireFaultAdapter
    if (!adapter) return Promise.reject(new Error('TCP wire adapter is unavailable'))
    const selectedFault = fault ?? (suppliedContext === undefined
      ? this.transportFaultProvider?.(context)
      : undefined)
    return adapter.send(wire, context, selectedFault, signal)
  }

  private writeWireChunk(
    socket: Socket,
    generation: number,
    wire: Buffer,
    signal?: AbortSignal,
    context?: TransportWriteContext | readonly TransportWriteContext[],
  ): Promise<void> {
    if (this.socket !== socket || socket.destroyed || generation !== this.connectionGeneration)
      return Promise.reject(new Error('TCP connection changed before wire write'))
    const connectionSignal = this.connectionLifecycle.signal
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (error?: Error): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        this.lifecycle.signal.removeEventListener('abort', onAbort)
        connectionSignal.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else {
          if (Array.isArray(context)) {
            const decoded = new FrameStreamDecoder().push(wire).filter((item) => item.ok)
            for (let index = 0; index < context.length; index += 1) {
              const item = decoded[index]
              this.emitProtocolFrame({
                direction: 'tx', raw: item?.wire ?? Buffer.alloc(0), crc: item ? 'valid' : 'invalid',
                sequence: item?.frame.sequence ?? context[index].sequence,
                type: item?.frame.type ?? context[index].type,
                body: item?.frame.body,
                context: context[index],
                error: item ? undefined : 'TRANSPORT_FAULT',
              })
            }
          } else {
            const singleContext = context as TransportWriteContext | undefined
            let decoded: DecodedFrame | undefined
            try { decoded = decodeFrame(wire) } catch { /* actual malformed chunks remain diagnosable */ }
            this.emitProtocolFrame({
              direction: 'tx', raw: wire, crc: decoded ? 'valid' : 'invalid',
              sequence: decoded?.sequence ?? singleContext?.sequence,
              type: decoded?.type ?? singleContext?.type,
              body: decoded?.body,
              context: singleContext,
              error: decoded ? undefined : 'TRANSPORT_FAULT',
            })
          }
          resolve()
        }
      }
      const onAbort = (): void => settle(new Error('Write aborted'))
      signal?.addEventListener('abort', onAbort, { once: true })
      this.lifecycle.signal.addEventListener('abort', onAbort, { once: true })
      connectionSignal.addEventListener('abort', onAbort, { once: true })
      socket.write(wire, (error) => {
        settle(error ?? undefined)
      })
    })
  }

  private nextSequence(): number {
    return this.sequence.take()
  }

  private emitProtocolFrame(input: {
    readonly direction: 'rx' | 'tx'
    readonly raw: Buffer
    readonly crc: 'valid' | 'invalid' | 'not-checked'
    readonly sequence?: number
    readonly type?: number
    readonly body?: Buffer
    readonly error?: string
    readonly context?: TransportWriteContext
  }): void {
    const identity = input.type === undefined || input.body === undefined
      ? {}
      : decodeFrameIdentity(input.type, input.body)
    const event: TcpProtocolFrameEvent = Object.freeze({
      at: Date.now(), direction: input.direction, rawHex: input.raw.toString('hex'),
      type: input.type, sequence: input.sequence, crc: input.crc, error: input.error,
      pileCode: (identity.pileCode ?? input.context?.pileId) as PileCode | undefined,
      gunCode: (identity.gunCode ?? input.context?.gunId) as GunCode | undefined,
    })
    this.emitObservers('protocolFrame', event)
  }

  private failAuthentication(error: Error): void {
    if (this.loginTimer) clearTimeout(this.loginTimer)
    this.loginTimer = undefined
    const socket = this.socket
    if (!socket) return
    if (this.reconnectDelaysMs.length === 0) {
      this.failTerminalStartup(error)
      return
    }
    this.emitRecovering(error)
    this.terminateSocket(socket)
    this.scheduleReconnect(error)
  }

  private onSocketFailure(socket: Socket, error: Error): void {
    if (this.stopped || this.socket !== socket) return
    this.emitObservers('networkError', error)
    this.handleSocketTermination(socket, error)
  }

  private onSocketEnd(socket: Socket): void {
    this.handleSocketTermination(socket, new Error('TCP connection ended'))
  }

  private onSocketClose(socket: Socket): void {
    this.handleSocketTermination(socket, new Error('TCP connection closed'))
  }

  private handleSocketTermination(socket: Socket, error: Error): void {
    if (this.stopped || this.socket !== socket) return
    const canRecover = this._state === 'online' || this.connectionIsRecovery || this.reconnectDelaysMs.length > 0
    this.terminateSocket(socket)
    if (!canRecover) {
      this.failTerminalStartup(error)
      return
    }
    this.emitRecovering(error)
    this.scheduleReconnect(error)
  }

  private recover(error: Error): void {
    const socket = this.socket
    if (this.stopped || !socket) return
    this.emitRecovering(error)
    this.terminateSocket(socket)
    this.scheduleReconnect(error)
  }

  private scheduleReconnect(error: Error): void {
    if (this.stopped) return
    if (this.reconnectTimer) return
    if (this.reconnectDelaysMs.length === 0) {
      this.failTerminalStartup(error)
      return
    }
    this.setState('recovering')
    const index = Math.min(this.reconnectIndex, this.reconnectDelaysMs.length - 1)
    const delay = this.reconnectDelaysMs[index]
    this.reconnectIndex += 1
    this.reconnectTimer = this.reconnectScheduler.set(() => {
      this.reconnectTimer = undefined
      this.connect(true)
    }, delay)
    this.emitObservers('reconnectScheduled', delay)
  }

  private clearConnectionTimers(): void {
    if (this.loginTimer) clearTimeout(this.loginTimer)
    this.loginTimer = undefined
    for (const timer of this.heartbeatTimers.values()) clearTimeout(timer)
    this.heartbeatTimers.clear()
    this.outstanding.clear()
  }

  private clearTimers(): void {
    this.clearConnectionTimers()
    if (this.reconnectTimer !== undefined) this.reconnectScheduler.clear(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  private emitRecovering(error: Error): void {
    this.emitObservers('recovering', error)
    this.setState('recovering')
  }

  private failTerminalStartup(error: Error): void {
    this.stopped = true
    this.lifecycle.abort()
    this.connectionLifecycle.abort()
    const socket = this.socket
    if (socket) this.terminateSocket(socket)
    this.clearTimers()
    this.setState('disconnected')
    this.rejectStartup(error)
    this.emitObservers('startupError', error)
  }

  private terminateSocket(socket: Socket): void {
    if (this.socket !== socket) return
    this.socket = undefined
    this.wireFaultAdapter?.close(new Error('TCP connection terminated'))
    this.wireFaultAdapter = undefined
    this.connectionLifecycle.abort()
    this.clearConnectionTimers()
    this.detachSocket(socket)
    if (!socket.destroyed) socket.destroy()
  }

  private detachSocket(socket: Socket): void {
    const listeners = this.socketListeners
    if (!listeners) return
    socket.removeListener('connect', listeners.connect)
    socket.removeListener('data', listeners.data)
    socket.removeListener('error', listeners.error)
    socket.removeListener('end', listeners.end)
    socket.removeListener('close', listeners.close)
    this.socketListeners = undefined
  }

  private setState(state: TcpClientState): void {
    if (this._state === state) return
    this._state = state
    this.emitObservers('state', state)
  }

  private emitObservers(event: string, ...arguments_: unknown[]): void {
    for (const listener of this.rawListeners(event)) {
      try {
        const result = Reflect.apply(listener, this, arguments_)
        if (result !== null && (typeof result === 'object' || typeof result === 'function') &&
          typeof (result as { then?: unknown }).then === 'function') {
          void Promise.resolve(result).catch((error: unknown) => this.reportObserverError(event, error))
        }
      } catch (error) {
        this.reportObserverError(event, error)
      }
    }
  }

  private reportObserverError(event: string, error: unknown): void {
    if (event === 'observerError') return
    for (const diagnostic of this.rawListeners('observerError')) {
      try {
        const result = Reflect.apply(diagnostic, this, [{ event, error }])
        if (result !== null && (typeof result === 'object' || typeof result === 'function') &&
          typeof (result as { then?: unknown }).then === 'function') {
          void Promise.resolve(result).catch(() => undefined)
        }
      } catch { /* diagnostics cannot recurse */ }
    }
  }

  private resolveStartup(): void {
    const resolve = this.startResolve
    this.startResolve = undefined
    this.startReject = undefined
    resolve?.()
  }

  private rejectStartup(error: Error): void {
    const reject = this.startReject
    this.startResolve = undefined
    this.startReject = undefined
    reject?.(error)
  }
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

function decodeFrameIdentity(type: number, body: Buffer): { pileCode?: PileCode; gunCode?: GunCode } {
  const codecs = codecMap as Readonly<Record<number, { decode(value: Buffer): unknown }>>
  const codec = codecs[type]
  if (!codec) return {}
  try {
    const decoded = codec.decode(body)
    if (typeof decoded !== 'object' || decoded === null) return {}
    const value = decoded as { pileCode?: unknown; gunCode?: unknown }
    return {
      ...(typeof value.pileCode === 'string' ? { pileCode: value.pileCode as PileCode } : {}),
      ...(typeof value.gunCode === 'string' ? { gunCode: value.gunCode as GunCode } : {}),
    }
  } catch {
    return {}
  }
}
