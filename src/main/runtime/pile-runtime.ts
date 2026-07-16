import { Buffer } from 'node:buffer'
import type { EventEmitter } from 'node:events'

import type { BillingModel } from '../../core/billing/model'
import {
  advanceBillRetry,
  createBillRetryState,
  type BillRetryState,
  type BillRetryStrategy,
} from '../../core/domain/bill-retry'
import type { BillRecord } from '../../core/domain/gun-machine'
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
import { TcpClient } from '../network/tcp-client'
import { GunRuntime, type PeriodicMessage } from './gun-runtime'

export interface PileTransport extends Pick<EventEmitter, 'on' | 'off'> {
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
}

export interface ProtocolRuntimeEvent {
  readonly at: number
  readonly direction: 'in' | 'out' | 'error'
  readonly type?: number
  readonly sequence?: number
  readonly detail?: string
}

export class PileRuntime {
  readonly guns = new Map<GunCode, GunRuntime>()
  readonly protocolEvents: ProtocolRuntimeEvent[] = []
  readonly billRetries = new Map<string, BillRetryState>()
  private readonly billTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly transport: PileTransport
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

  constructor(readonly options: PileRuntimeOptions) {
    if (options.gunCodes.length < 1 || options.gunCodes.length > 8) {
      throw new RangeError('A pile must have from one to eight guns')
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
  }

  get billingModelValid(): boolean {
    return this._billingModelValid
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
    for (const timer of this.billTimers.values()) clearTimeout(timer)
    this.billTimers.clear()
    this.transport.off('frame', this.onFrameListener)
    this.transport.off('online', this.onOnlineListener)
    this.transport.off('recovering', this.onRecoveringListener)
    this.transport.off('protocolError', this.onProtocolErrorListener)
    await this.transport.stop()
  }

  async beginAuthorization(gunCode: GunCode, method: 'card' | 'vin', credential: Buffer | string): Promise<boolean> {
    if (!this._billingModelValid) return false
    const gun = this.guns.get(gunCode)
    if (!gun) return false
    return gun.dispatch({
      type: 'beginAuthorization',
      now: Date.now(),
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

  snapshot(): { readonly at: number; readonly guns: readonly ReturnType<GunRuntime['snapshot']>[] } | undefined {
    const now = Date.now()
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
    this.protocolEvents.push({ at: Date.now(), direction: 'in', type: frame.type, sequence: frame.sequence })
    try {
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
      if (frame.type === MessageType.BILLING_MODEL_RESPONSE) {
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
        return
      }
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
        await gun.dispatch({ type: 'remoteStart', now: Date.now(), request }, frame.sequence)
        return
      }
      if (frame.type === MessageType.PLATFORM_START_RESPONSE) {
        const response = platformStartResponseCodec.decode(frame.body)
        const gun = this.matchGun(response.pileCode, response.gunCode)
        const attempt = gun.gunState.authAttempt
        if (attempt) await gun.dispatch({ type: 'authorizationResponse', now: Date.now(), generation: attempt.generation, response })
        return
      }
      if (frame.type === MessageType.REMOTE_STOP_REQUEST) {
        const request = remoteStopRequestCodec.decode(frame.body)
        await this.matchGun(request.pileCode, request.gunCode).dispatch({
          type: 'remoteStop', now: Date.now(), request,
        }, frame.sequence)
        return
      }
      if (frame.type === MessageType.TRANSACTION_CONFIRMATION) {
        const confirmation = transactionConfirmationCodec.decode(frame.body)
        const key = confirmation.transactionId.toString('hex')
        const state = this.billRetries.get(key)
        if (state) this.commitBillTransition(state, advanceBillRetry(state, {
          type: 'confirmation', now: Date.now(), result: confirmation.result,
        }))
      }
    } catch (error) {
      this._billingModelValid = false
      this.logError(error)
    }
  }

  private matchGun(pileCode: PileCode, gunCode: GunCode): GunRuntime {
    if (pileCode !== this.options.pileCode) throw new Error('Platform message pile identity mismatch')
    const gun = this.guns.get(gunCode)
    if (!gun) throw new Error('Platform message gun identity mismatch')
    return gun
  }

  private async send(message: PeriodicMessage | {
    readonly type: typeof MessageType.BILLING_MODEL_VERIFY_REQUEST
    readonly body: Parameters<typeof billingModelVerifyRequestCodec.encode>[0]
  } | {
    readonly type: typeof MessageType.BILLING_MODEL_REQUEST
    readonly body: Parameters<typeof billingModelRequestCodec.encode>[0]
  }): Promise<void> {
    const codec = codecMap[message.type] as { encode(value: unknown): Buffer }
    const sequence = await this.transport.writeActive(message.type, codec.encode(message.body))
    this.protocolEvents.push({ at: Date.now(), direction: 'out', type: message.type, sequence })
  }

  private async writeResponse(sequence: number, message: PeriodicMessage): Promise<void> {
    const codec = codecMap[message.type] as { encode(value: unknown): Buffer }
    await this.transport.writeResponse(sequence, message.type, codec.encode(message.body))
    this.protocolEvents.push({ at: Date.now(), direction: 'out', type: message.type, sequence })
  }

  private async persistAndSendBill(bill: BillRecord): Promise<void> {
    const state = createBillRetryState(bill, this.options.billRetryStrategy ?? 'COMBINED')
    this.billRetries.set(state.transactionKey, state)
    await this.sendBill(state)
  }

  private async sendBill(state: BillRetryState): Promise<void> {
    const due = advanceBillRetry(state, { type: 'automaticSendDue', now: Date.now() })
    const send = due.effects.find((effect) => effect.type === 'send')
    if (!send) return
    try {
      await this.send(send.message)
      this.commitBillTransition(state, advanceBillRetry(state, { type: 'writeSucceeded', now: Date.now(), mode: 'automatic' }))
    } catch (error) {
      this.commitBillTransition(state, advanceBillRetry(state, {
        type: 'writeFailed', now: Date.now(), mode: 'automatic', reason: String(error),
      }))
    }
  }

  private commitBillTransition(previous: BillRetryState, transition: ReturnType<typeof advanceBillRetry>): void {
    this.billRetries.set(previous.transactionKey, transition.state)
    const timer = this.billTimers.get(previous.transactionKey)
    if (timer) clearTimeout(timer)
    const schedule = transition.effects.find((effect) => effect.type === 'schedule')
    if (schedule) this.restoreBill(transition.state)
  }

  private restoreBill(state: BillRetryState): void {
    if (state.status !== 'pending' || state.nextRetryAt === undefined) return
    const timer = setTimeout(() => void this.sendBill(this.billRetries.get(state.transactionKey) ?? state),
      Math.max(0, state.nextRetryAt - Date.now()))
    this.billTimers.set(state.transactionKey, timer)
  }

  private logError(error: unknown): void {
    this.protocolEvents.push({ at: Date.now(), direction: 'error', detail: error instanceof Error ? error.message : String(error) })
  }
}
