import { Buffer } from 'node:buffer'
import type { EventEmitter } from 'node:events'

import type { BillingModel } from '../../core/billing/model'
import {
  advanceBillRetry,
  createBillRetryState,
  type BillRetryState,
  type BillRetryStrategy,
} from '../../core/domain/bill-retry'
import type { BillRecord, GunFault } from '../../core/domain/gun-machine'
import type { DecodedFrame } from '../../core/protocol/frame'
import {
  billingModelRequestCodec,
  billingModelResponseCodec,
  billingModelVerifyRequestCodec,
  billingModelVerifyResponseCodec,
  codecMap,
  MessageType,
  platformStartResponseCodec,
  realtimeRequestCodec,
  remoteStartRequestCodec,
  remoteStopRequestCodec,
  transactionConfirmationCodec,
  type GunCode,
  type PileCode,
} from '../../core/protocol/messages'
import { TcpClient, type TcpProtocolFrameEvent } from '../network/tcp-client'
import { GunRuntime, type PeriodicMessage, type RuntimeScheduler } from './gun-runtime'

export interface PileTransport extends Pick<EventEmitter, 'on' | 'off'> {
  readonly protocolFrameEvents?: boolean
  start(): Promise<void>
  stop(): Promise<void>
  writeActive(type: number, body: Buffer, signal?: AbortSignal): Promise<number>
  writeResponse(sequence: number, type: number, body: Buffer, signal?: AbortSignal): Promise<void>
}

export interface PileRuntimeOptions {
  readonly pileCode: PileCode
  readonly pileType: 'AC' | 'DC'
  readonly gunCodes: readonly GunCode[]
  readonly billingModel: BillingModel
  readonly host?: string
  readonly port?: number
  readonly transport?: PileTransport
  readonly billRetryStrategy?: BillRetryStrategy
  readonly snapshotIntervalMs?: number
  readonly now?: () => number
  readonly chargingPowerWatts?: bigint
  readonly billingSpeed?: number
  readonly batteryCapacityWh?: bigint
  readonly scheduler?: RuntimeScheduler
}

export interface ProtocolRuntimeEvent {
  readonly at: number
  readonly direction: 'in' | 'out' | 'error'
  readonly type?: number
  readonly sequence?: number
  readonly detail?: string
  readonly rawHex?: string
  readonly crc?: 'valid' | 'invalid'
  readonly pileCode?: PileCode
  readonly gunCode?: GunCode
}

export class PileRuntime {
  readonly guns = new Map<GunCode, GunRuntime>()
  readonly protocolEvents: ProtocolRuntimeEvent[] = []
  readonly billRetries = new Map<string, BillRetryState>()
  private readonly billTimers = new Map<string, unknown>()
  private readonly transport: PileTransport
  private readonly scheduler: RuntimeScheduler
  private modelRequestOutstanding = false
  private started = false
  private lastSnapshotAt = 0
  private _billingModelValid = false

  private readonly onFrameListener = (frame: DecodedFrame): void => void this.onFrame(frame)
  private readonly onOnlineListener = (): void => {
    void this.onOnline().catch((error: unknown) => this.logError(error))
  }
  private readonly onRecoveringListener = (error: unknown): void => {
    this.logError(error)
    this.onDisconnected()
  }
  private readonly onProtocolErrorListener = (error: unknown): void => this.logError(error)
  private readonly onProtocolFrameListener = (event: TcpProtocolFrameEvent): void => {
    this.protocolEvents.push({
      at: event.at,
      direction: event.direction === 'rx' ? 'in' : 'out',
      type: event.type,
      sequence: event.sequence,
      detail: event.error,
      rawHex: event.rawHex,
      crc: event.crc,
      pileCode: event.pileCode,
      gunCode: event.gunCode,
    })
  }

  constructor(readonly options: PileRuntimeOptions) {
    if (options.gunCodes.length < 1 || options.gunCodes.length > 8) {
      throw new RangeError('A pile must have from one to eight guns')
    }
    this.scheduler = options.scheduler ?? {
      set: (callback, delayMs) => setTimeout(callback, delayMs),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    }
    this.transport = options.transport ?? new TcpClient({
      host: options.host ?? '127.0.0.1',
      port: options.port ?? 0,
      pileCode: options.pileCode,
      pileType: options.pileType,
      gunCodes: options.gunCodes,
      gunStatus: (gunCode) => this.guns.get(gunCode)?.gunState.phase === 'charging' ? 1 : 0,
    })
    for (const gunCode of options.gunCodes) {
      this.guns.set(gunCode, new GunRuntime({
        pileCode: options.pileCode,
        gunCode,
        pileType: options.pileType,
        billingModel: options.billingModel,
        now: options.now,
        chargingPowerWatts: options.chargingPowerWatts,
        billingSpeed: options.billingSpeed,
        batteryCapacityWh: options.batteryCapacityWh,
        scheduler: this.scheduler,
        send: (message) => this.send(message),
        respond: (sequence, message) => this.writeResponse(sequence, message),
        onBill: (bill) => this.persistAndSendBill(bill),
        onEvent: ({ event }) => this.protocolEvents.push({
          at: event.at, direction: 'error', detail: `${event.kind}${event.detail ? `: ${event.detail}` : ''}`,
        }),
      }))
    }
    this.transport.on('frame', this.onFrameListener)
    this.transport.on('online', this.onOnlineListener)
    this.transport.on('recovering', this.onRecoveringListener)
    this.transport.on('protocolError', this.onProtocolErrorListener)
    this.transport.on('protocolFrame', this.onProtocolFrameListener)
  }

  get billingModelValid(): boolean {
    return this._billingModelValid
  }

  get billTimerCount(): number {
    return this.billTimers.size
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    try {
      await this.transport.start()
    } catch (error) {
      this.started = false
      throw error
    }
  }

  async stop(): Promise<void> {
    if (!this.started) return
    this.started = false
    for (const gun of this.guns.values()) gun.stop()
    for (const timer of this.billTimers.values()) this.scheduler.clear(timer)
    this.billTimers.clear()
    this.transport.off('frame', this.onFrameListener)
    this.transport.off('online', this.onOnlineListener)
    this.transport.off('recovering', this.onRecoveringListener)
    this.transport.off('protocolError', this.onProtocolErrorListener)
    this.transport.off('protocolFrame', this.onProtocolFrameListener)
    await this.transport.stop()
  }

  async beginAuthorization(gunCode: GunCode, method: 'card' | 'vin', credential: Buffer | string): Promise<boolean> {
    if (!this._billingModelValid) return false
    const gun = this.guns.get(gunCode)
    if (!gun) return false
    return gun.dispatch({
      type: 'beginAuthorization',
      now: this.now(),
      method,
      request: {
        pileCode: this.options.pileCode,
        gunCode,
        startMethod: method === 'card' ? 1 : 3,
        passwordRequired: 0,
        physicalCard: Buffer.isBuffer(credential) ? Buffer.from(credential) : Buffer.alloc(8),
        passwordMd5: Buffer.alloc(16),
        vin: typeof credential === 'string' ? credential : '',
      },
    })
  }

  async takeGun(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'takeGun', now: this.now() })
  }

  async returnGun(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'returnGun', now: this.now() })
  }

  async plugIn(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'plugIn', now: this.now() })
  }

  async unplug(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'unplug', now: this.now() })
  }

  async enterCharging(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'enterCharging', now: this.now() })
  }

  async localStop(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'localStop', now: this.now() })
  }

  async emergencyStop(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'emergencyStop', now: this.now() })
  }

  async resetEmergencyStop(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'resetEmergencyStop', now: this.now() })
  }

  async setFault(gunCode: GunCode, fault: GunFault): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'setFault', now: this.now(), fault })
  }

  async clearFault(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'clearFault', now: this.now() })
  }

  snapshot(): { readonly at: number; readonly guns: readonly ReturnType<GunRuntime['snapshot']>[] } | undefined {
    const now = this.now()
    if (now - this.lastSnapshotAt < (this.options.snapshotIntervalMs ?? 250)) return undefined
    this.lastSnapshotAt = now
    return { at: now, guns: [...this.guns.values()].map((gun) => gun.snapshot()) }
  }

  private async onOnline(): Promise<void> {
    if (!this.started) return
    for (const gun of this.guns.values()) {
      gun.updateConnected(true)
      gun.startPeriodic()
    }
    this._billingModelValid = false
    this.modelRequestOutstanding = false
    await this.send({
      type: MessageType.BILLING_MODEL_VERIFY_REQUEST,
      body: { pileCode: this.options.pileCode, modelCode: this.options.billingModel.modelCode },
    })
    for (const state of this.billRetries.values()) this.restoreBill(state)
  }

  private onDisconnected(): void {
    this._billingModelValid = false
    for (const gun of this.guns.values()) {
      gun.updateConnected(false)
      gun.stop()
    }
  }

  private async onFrame(frame: DecodedFrame): Promise<void> {
    if (!this.transport.protocolFrameEvents) {
      this.protocolEvents.push({ at: this.now(), direction: 'in', type: frame.type, sequence: frame.sequence })
    }
    if (
      frame.type === MessageType.BILLING_MODEL_VERIFY_RESPONSE ||
      frame.type === MessageType.BILLING_MODEL_RESPONSE
    ) {
      try {
        await this.onBillingModelFrame(frame)
      } catch (error) {
        this._billingModelValid = false
        this.logError(error)
      }
      return
    }
    try {
      if (frame.type === MessageType.REALTIME_REQUEST) {
        const request = realtimeRequestCodec.decode(frame.body)
        const gun = this.matchGun(request.pileCode, request.gunCode)
        const message = gun.realtimeMessage()
        await this.writeResponse(frame.sequence, message)
        return
      }
      if (frame.type === MessageType.REMOTE_START_REQUEST) {
        const request = remoteStartRequestCodec.decode(frame.body)
        const gun = this.matchGun(request.pileCode, request.gunCode)
        if (!this._billingModelValid) {
          await this.writeResponse(frame.sequence, {
            type: MessageType.REMOTE_START_RESPONSE,
            body: { ...request, result: 0, failureReason: 3 },
          })
          return
        }
        await gun.dispatch({ type: 'remoteStart', now: this.now(), request }, frame.sequence)
        return
      }
      if (frame.type === MessageType.PLATFORM_START_RESPONSE) {
        const response = platformStartResponseCodec.decode(frame.body)
        const gun = this.matchGun(response.pileCode, response.gunCode)
        const attempt = gun.gunState.authAttempt
        if (attempt) await gun.dispatch({ type: 'authorizationResponse', now: this.now(), generation: attempt.generation, response })
        return
      }
      if (frame.type === MessageType.REMOTE_STOP_REQUEST) {
        const request = remoteStopRequestCodec.decode(frame.body)
        await this.matchGun(request.pileCode, request.gunCode).dispatch({
          type: 'remoteStop', now: this.now(), request,
        }, frame.sequence)
        return
      }
      if (frame.type === MessageType.TRANSACTION_CONFIRMATION) {
        const confirmation = transactionConfirmationCodec.decode(frame.body)
        const key = confirmation.transactionId.toString('hex')
        const state = this.billRetries.get(key)
        if (state) this.commitBillTransition(state, advanceBillRetry(state, {
          type: 'confirmation', now: this.now(), result: confirmation.result,
        }))
      }
    } catch (error) {
      this.logError(error)
    }
  }

  private async onBillingModelFrame(frame: DecodedFrame): Promise<void> {
    if (frame.type === MessageType.BILLING_MODEL_VERIFY_RESPONSE) {
      const response = billingModelVerifyResponseCodec.decode(frame.body)
      if (
        response.pileCode === this.options.pileCode &&
        response.modelCode === this.options.billingModel.modelCode &&
        response.result === 0
      ) {
        this._billingModelValid = true
        this.modelRequestOutstanding = false
      } else {
        this._billingModelValid = false
        if (!this.modelRequestOutstanding) {
          this.modelRequestOutstanding = true
          await this.send({ type: MessageType.BILLING_MODEL_REQUEST, body: { pileCode: this.options.pileCode } })
        }
      }
      return
    }
    const response = billingModelResponseCodec.decode(frame.body)
    if (response.pileCode !== this.options.pileCode) throw new Error('Billing model pile identity mismatch')
    const model: BillingModel = {
      modelCode: response.modelCode,
      sharpElectricityRate: response.sharpElectricityRate,
      sharpServiceRate: response.sharpServiceRate,
      peakElectricityRate: response.peakElectricityRate,
      peakServiceRate: response.peakServiceRate,
      flatElectricityRate: response.flatElectricityRate,
      flatServiceRate: response.flatServiceRate,
      valleyElectricityRate: response.valleyElectricityRate,
      valleyServiceRate: response.valleyServiceRate,
      lossPercent: response.lossPercent,
      periods: response.periods,
    }
    for (const gun of this.guns.values()) gun.updateBillingModel(model)
    this._billingModelValid = true
    this.modelRequestOutstanding = false
  }

  private matchGun(pileCode: PileCode, gunCode: GunCode): GunRuntime {
    if (pileCode !== this.options.pileCode) throw new Error('Platform message pile identity mismatch')
    const gun = this.guns.get(gunCode)
    if (!gun) throw new Error('Platform message gun identity mismatch')
    return gun
  }

  private gun(gunCode: GunCode): GunRuntime {
    const gun = this.guns.get(gunCode)
    if (!gun) throw new Error('Unknown gun')
    return gun
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private async send(message: PeriodicMessage | {
    readonly type: typeof MessageType.BILLING_MODEL_VERIFY_REQUEST
    readonly body: Parameters<typeof billingModelVerifyRequestCodec.encode>[0]
  } | {
    readonly type: typeof MessageType.BILLING_MODEL_REQUEST
    readonly body: Parameters<typeof billingModelRequestCodec.encode>[0]
  }): Promise<void> {
    const codec = codecMap[message.type] as { encode(value: unknown): Buffer }
    const retryState = message.type === MessageType.TRANSACTION_RECORD && 'transactionId' in message.body
      ? this.billRetries.get((message.body.transactionId as Buffer).toString('hex'))
      : undefined
    try {
      const sequence = await this.transport.writeActive(message.type, codec.encode(message.body))
      if (!this.transport.protocolFrameEvents) {
        this.protocolEvents.push({ at: this.now(), direction: 'out', type: message.type, sequence })
      }
      if (retryState) {
        this.commitBillTransition(retryState, advanceBillRetry(retryState, {
          type: 'writeSucceeded', now: this.now(), mode: 'automatic',
        }))
      }
    } catch (error) {
      if (retryState) {
        this.commitBillTransition(retryState, advanceBillRetry(retryState, {
          type: 'writeFailed', now: this.now(), mode: 'automatic', reason: String(error),
        }))
      }
      throw error
    }
  }

  private async writeResponse(sequence: number, message: PeriodicMessage): Promise<void> {
    const codec = codecMap[message.type] as { encode(value: unknown): Buffer }
    await this.transport.writeResponse(sequence, message.type, codec.encode(message.body))
    if (!this.transport.protocolFrameEvents) {
      this.protocolEvents.push({ at: this.now(), direction: 'out', type: message.type, sequence })
    }
  }

  private async persistAndSendBill(bill: BillRecord): Promise<void> {
    const state = createBillRetryState(bill, this.options.billRetryStrategy ?? 'COMBINED')
    this.billRetries.set(state.transactionKey, state)
  }

  private async sendBill(state: BillRetryState): Promise<void> {
    const due = advanceBillRetry(state, { type: 'automaticSendDue', now: this.now() })
    const send = due.effects.find((effect) => effect.type === 'send')
    if (!send) return
    try {
      await this.send(send.message)
    } catch {
      // send() records the failed write against the retry state.
    }
  }

  private commitBillTransition(previous: BillRetryState, transition: ReturnType<typeof advanceBillRetry>): void {
    this.billRetries.set(previous.transactionKey, transition.state)
    const timer = this.billTimers.get(previous.transactionKey)
    if (timer !== undefined) {
      this.scheduler.clear(timer)
      if (this.billTimers.get(previous.transactionKey) === timer) {
        this.billTimers.delete(previous.transactionKey)
      }
    }
    const schedule = transition.effects.find((effect) => effect.type === 'schedule')
    if (schedule) this.restoreBill(transition.state)
  }

  private restoreBill(state: BillRetryState): void {
    if (state.status !== 'pending' || state.nextRetryAt === undefined) return
    const existing = this.billTimers.get(state.transactionKey)
    if (existing !== undefined) {
      this.scheduler.clear(existing)
      if (this.billTimers.get(state.transactionKey) === existing) {
        this.billTimers.delete(state.transactionKey)
      }
    }
    const timer = this.scheduler.set(
      () => {
        if (this.billTimers.get(state.transactionKey) !== timer) return
        this.billTimers.delete(state.transactionKey)
        void this.sendBill(this.billRetries.get(state.transactionKey) ?? state)
      },
      Math.max(0, state.nextRetryAt - this.now()),
    )
    this.billTimers.set(state.transactionKey, timer)
  }

  private logError(error: unknown): void {
    this.protocolEvents.push({ at: this.now(), direction: 'error', detail: error instanceof Error ? error.message : String(error) })
  }
}
