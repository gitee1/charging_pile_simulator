import { Buffer } from 'node:buffer'
import type { EventEmitter } from 'node:events'

import type { BillingModel } from '../../core/billing/model'
import { validateCombinedClockOffset } from '../../core/billing/clock'
import {
  advanceBillRetry,
  createBillRetryState,
  serializeBillRetryState,
  type BillRetryState,
  type BillRetryStrategy,
} from '../../core/domain/bill-retry'
import type { BillRecord, GunFault } from '../../core/domain/gun-machine'
import { remoteStartFailure, type RemoteStartFailure, type StartupFailure } from '../../core/domain/start-policy'
import type { DecodedFrame } from '../../core/protocol/frame'
import {
  billingModelRequestCodec,
  billingModelResponseCodec,
  billingModelVerifyRequestCodec,
  billingModelVerifyResponseCodec,
  billingModelSettingCodec,
  codecMap,
  MessageType,
  platformStartResponseCodec,
  platformBalanceUpdateCodec,
  qrCodeSettingCodec,
  realtimeRequestCodec,
  remoteStartRequestCodec,
  remoteStopRequestCodec,
  transactionConfirmationCodec,
  timeSettingCodec,
  workSettingCodec,
  type GunCode,
  type PileCode,
} from '../../core/protocol/messages'
import { TcpClient, type TcpProtocolFrameEvent } from '../network/tcp-client'
import { RecoveryCoordinator } from '../network/recovery'
import {
  InMemoryBillRetryRepository,
  type BillRetryRepository,
} from '../persistence/bill-retry-repository'
import type { JsonPowerLossCheckpoints } from '../persistence/power-loss-checkpoints'
import { GunRuntime, type PeriodicMessage, type RuntimeScheduler } from './gun-runtime'
import { PlatformSettingsState, type PlatformSettingsSnapshot } from './platform-settings-state'
import type {
  ScenarioFault, ScenarioProgressSnapshot, ScenarioRunner, ScenarioRuntimeParameters,
  ScenarioStopCause, ScenarioTarget, TransportFault, TransportFaultProvider, TransportWriteContext,
} from './scenario-runner'
import { sensitiveRangesForFrame, type SessionLog } from '../persistence/session-log'

export interface PileTransport extends Pick<EventEmitter, 'on' | 'off'> {
  readonly protocolFrameEvents?: boolean
  start(signal?: AbortSignal): Promise<void>
  stop(signal?: AbortSignal): Promise<void>
  writeActive(type: number, body: Buffer, signal?: AbortSignal, fault?: TransportFault, context?: TransportWriteContext): Promise<number>
  writeActiveBatch?(requests: readonly {
    readonly type: number
    readonly body: Buffer
    readonly context: TransportWriteContext
  }[], signal?: AbortSignal, fault?: TransportFault): Promise<readonly number[]>
  writeResponse(sequence: number, type: number, body: Buffer, signal?: AbortSignal, fault?: TransportFault, context?: TransportWriteContext): Promise<void>
  setTransportFaultProvider?(provider: TransportFaultProvider): void
  setPostLoginRecovery?(recovery: (signal: AbortSignal) => Promise<void>): void
}

export interface PileRuntimeOptions {
  readonly pileCode: PileCode
  readonly pileType: 'AC' | 'DC'
  readonly gunCodes: readonly GunCode[]
  readonly protocolVersion?: number
  readonly billingModel: BillingModel
  readonly host?: string
  readonly port?: number
  readonly transport?: PileTransport
  readonly billRetryStrategy?: BillRetryStrategy
  readonly snapshotIntervalMs?: number
  readonly now?: () => number
  readonly chargingPowerWatts?: bigint
  readonly ratedPowerWatts?: bigint
  readonly idleRealtimeIntervalSeconds?: number
  readonly chargingRealtimeIntervalSeconds?: number
  readonly billingSpeed?: number
  readonly batteryCapacityWh?: bigint
  readonly scheduler?: RuntimeScheduler
  readonly protocolEventLimit?: number
  readonly protocolEventSink?: ProtocolEventSink
  readonly billRetryRepository?: BillRetryRepository
  readonly powerLossCheckpoints?: Pick<JsonPowerLossCheckpoints, 'load' | 'save' | 'clear'>
  readonly disconnectPolicy?: 'CONTINUE_LOCAL_CHARGING' | 'STOP_IMMEDIATELY'
  readonly scenarioController?: ScenarioRunner
  readonly frameLog?: Pick<SessionLog, 'appendFrameEvent'>
  readonly eventLog?: Pick<SessionLog, 'appendBusinessEvent'>
  readonly frameLogQueueLimit?: number
  readonly shutdownTimeoutMs?: number
  readonly onRealtimeReported?: (runtime: PileRuntime, gunCode: GunCode) => void | Promise<void>
  readonly onPlatformSettingsChanged?: (runtime: PileRuntime) => void | Promise<void>
  readonly onStarted?: (runtime: PileRuntime) => void
  readonly onStopped?: (runtime: PileRuntime) => void
}

export interface ProtocolEventSink {
  append(event: ProtocolRuntimeEvent): void | Promise<void>
}

export interface ProtocolRuntimeEvent {
  readonly at: number
  readonly direction: 'in' | 'out' | 'error'
  readonly type?: number
  readonly sequence?: number
  readonly detail?: string
  readonly rawHex?: string
  readonly crc?: 'valid' | 'invalid' | 'not-checked'
  readonly pileCode?: PileCode
  readonly gunCode?: GunCode
}

interface EffectiveLocalSettings {
  readonly ratedPowerWatts: bigint
  readonly testClockOffsetMs: number
}

interface LocalSettingsSnapshot {
  readonly effective: { readonly ratedPowerWatts: string; readonly testClockOffsetMs: number }
  readonly pending?: { readonly ratedPowerWatts: string; readonly testClockOffsetMs: number }
}

type BillTimerPolicy = 'transition-effects' | 'preserve-pending'
const AUTH_SEQUENCE_SPACE = 0x1_0000
const POWER_LOSS_CHECKPOINT_INTERVAL_MS = 5_000

export class PileRuntime {
  readonly guns = new Map<GunCode, GunRuntime>()
  readonly billRetries = new Map<string, BillRetryState>()
  private readonly eventRing: ProtocolRuntimeEvent[] = []
  private readonly protocolEventLimit: number
  private readonly billTimers = new Map<string, unknown>()
  private powerLossCheckpointTimer?: unknown
  private readonly automaticBillFlights = new Set<string>()
  private readonly transport: PileTransport
  private readonly scheduler: RuntimeScheduler
  private readonly billRepository: BillRetryRepository
  private readonly pendingSettlementBills = new Map<string, BillRetryState>()
  private readonly settlementPersistenceFlights = new Map<string, Promise<void>>()
  private readonly runtimeOperationFlights = new Set<Promise<unknown>>()
  private readonly frameLogFlights = new Set<Promise<void>>()
  private readonly frameLogQueueLimit: number
  private frameLogFirstFailure?: Error
  private frameLogFailureCount = 0
  private frameLogDropped = 0
  private frameLogEpoch = 0
  private readonly preparedScenarioBills = new Map<string, BillRecord[]>()
  private readonly scenarioStartFailures = new Map<GunCode, Extract<ScenarioFault, { type: 'START_FAILURE' }> []>()
  private readonly scenarioStopTransactions = new Map<GunCode, string>()
  private readonly pendingAuthorizations = new Map<GunCode, {
    readonly sequence: number
    readonly generation: number
    readonly connectionEpoch: number
  }>()
  private readonly retiredAuthorizationSequences = new Map<GunCode, Map<number, number>>()
  private readonly rejectedAuthorizationSequences = new Set<GunCode>()
  private readonly remoteStartFlights = new Map<GunCode, Set<Promise<void>>>()
  private readonly remoteStopTails = new Map<GunCode, Promise<void>>()
  private modelRequestOutstanding = false
  private disconnectSettlementFlight?: Promise<void>
  private manualNetworkStop?: Promise<void>
  private started = false
  private startFlight?: Promise<void>
  private queuedStartFlight?: Promise<void>
  private stopFlight?: Promise<void>
  private lifecycleTail = Promise.resolve()
  private platformSettingTail = Promise.resolve()
  private lifecycleGeneration = 0
  private connectionEpoch = 0
  private listenersBound = false
  private readonly usesPostLoginRecovery: boolean
  private onlineRecoveryFlight?: Promise<void>
  private lastSnapshotAt = 0
  private _billingModelValid = false
  private readonly shutdownTimeoutMs: number
  private lifecycleController = new AbortController()
  private readonly platformSettings: PlatformSettingsState
  private effectiveLocalSettings: EffectiveLocalSettings
  private pendingLocalSettings?: EffectiveLocalSettings

  private readonly onFrameListener = (frame: DecodedFrame): void => {
    this.trackRuntimeOperation(this.scheduleRemoteFrame(frame).catch((error: unknown) => this.logError(error, frame)))
  }
  private readonly onOnlineListener = (): void => {
    const flight = this.trackRuntimeOperation(this.onOnline().catch((error: unknown) => this.logError(error)))
    this.onlineRecoveryFlight = flight
    void flight.finally(() => {
      if (this.onlineRecoveryFlight === flight) this.onlineRecoveryFlight = undefined
    }).catch(() => undefined)
  }
  private readonly onRecoveringListener = (error: unknown): void => {
    this.logError(error)
    this.onDisconnected()
  }
  private readonly onProtocolErrorListener = (error: unknown): void => this.logError(error)
  private readonly onProtocolFrameListener = (event: TcpProtocolFrameEvent): void => {
    this.recordEvent({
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
    if (!this.options.frameLog) return
    if (this.frameLogFlights.size >= this.frameLogQueueLimit) {
      this.frameLogDropped += 1
      if (this.frameLogDropped === 1) {
        this.recordEvent({
          at: event.at, direction: 'error', pileCode: event.pileCode, gunCode: event.gunCode,
          detail: `frame-log-dropped: queue capacity ${this.frameLogQueueLimit} exceeded`,
        })
      }
      return
    }
    const epoch = this.frameLogEpoch
    const frameFlight = Promise.resolve(this.options.frameLog.appendFrameEvent({
      timestamp: event.at,
      pileId: event.pileCode ?? this.options.pileCode,
      gunId: event.gunCode ?? this.options.gunCodes[0],
      direction: event.direction === 'rx' ? 'IN' : 'OUT',
      protocolFamily: 'V16',
      protocolVersion: this.options.protocolVersion ?? 16,
      sequence: event.sequence ?? null,
      type: event.type ?? null,
      parseResult: event.error ? 'FRAME_ERROR' : 'OK',
      crc: event.crc === 'valid' ? 'VALID' : event.crc === 'invalid' ? 'INVALID' : 'NOT_CHECKED',
      hex: event.rawHex,
      sensitiveRanges: sensitiveRangesForFrame(event.type ?? null, event.rawHex),
    })).then(() => undefined).catch((error: unknown) => {
      if (epoch !== this.frameLogEpoch) return
      const failure = error instanceof Error ? error : new Error(String(error))
      this.frameLogFailureCount += 1
      if (!this.frameLogFirstFailure) {
        this.frameLogFirstFailure = failure
        this.logError(new Error(`frame-log-failed: ${failure.message}`, { cause: failure }))
      }
    })
    this.frameLogFlights.add(frameFlight)
    void frameFlight.finally(() => this.frameLogFlights.delete(frameFlight)).catch(() => undefined)
  }

  constructor(readonly options: PileRuntimeOptions) {
    if (options.gunCodes.length < 1 || options.gunCodes.length > 8) {
      throw new RangeError('A pile must have from one to eight guns')
    }
    this.scheduler = options.scheduler ?? {
      set: (callback, delayMs) => setTimeout(callback, delayMs),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    }
    this.protocolEventLimit = options.protocolEventLimit ?? 1_000
    if (!Number.isInteger(this.protocolEventLimit) || this.protocolEventLimit < 1) {
      throw new RangeError('Protocol event limit must be a positive integer')
    }
    this.frameLogQueueLimit = options.frameLogQueueLimit ?? 1_000
    if (!Number.isInteger(this.frameLogQueueLimit) || this.frameLogQueueLimit < 1) {
      throw new RangeError('Frame log queue limit must be a positive integer')
    }
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 30_000
    if (!Number.isSafeInteger(this.shutdownTimeoutMs) || this.shutdownTimeoutMs < 1)
      throw new RangeError('Shutdown timeout must be a positive safe integer')
    this.billRepository = options.billRetryRepository ?? new InMemoryBillRetryRepository()
    this.platformSettings = new PlatformSettingsState({
      pileCode: options.pileCode, gunCodes: options.gunCodes, billingModel: options.billingModel,
    })
    this.effectiveLocalSettings = {
      ratedPowerWatts: options.ratedPowerWatts ?? options.chargingPowerWatts ?? 10_000n,
      testClockOffsetMs: 0,
    }
    this.transport = options.transport ?? new TcpClient({
      host: options.host ?? '127.0.0.1',
      port: options.port ?? 0,
      pileCode: options.pileCode,
      pileType: options.pileType,
      gunCodes: options.gunCodes,
      gunStatus: (gunCode) => {
        const state = this.guns.get(gunCode)?.gunState
        return state?.fault || state?.emergencyStopped ? 1 : 0
      },
    })
    this.usesPostLoginRecovery = this.transport.setPostLoginRecovery !== undefined
    if (options.scenarioController) {
      this.transport.setTransportFaultProvider?.((context) => {
        const target: ScenarioTarget = {
          pileId: context.pileId, gunId: context.gunId, pileType: options.pileType,
        }
        const fault = options.scenarioController?.takeTransportFault(target, context)
        if (fault?.type === 'OMIT_FRAME') this.recordOmittedFrame(context)
        return fault
      })
    }
    this.transport.setPostLoginRecovery?.((signal) => this.trackRuntimeOperation(this.onOnline(signal)))
    for (const gunCode of options.gunCodes) {
      this.guns.set(gunCode, new GunRuntime({
        pileCode: options.pileCode,
        gunCode,
        pileType: options.pileType,
        billingModel: options.billingModel,
        now: options.now,
        chargingPowerWatts: options.chargingPowerWatts,
        ratedPowerWatts: options.ratedPowerWatts,
        idleRealtimeIntervalSeconds: options.idleRealtimeIntervalSeconds,
        chargingRealtimeIntervalSeconds: options.chargingRealtimeIntervalSeconds,
        billingSpeed: options.billingSpeed,
        batteryCapacityWh: options.batteryCapacityWh,
        scheduler: this.scheduler,
        settlementTimeoutMs: this.shutdownTimeoutMs,
        onStartAttemptChanged: () => this.onStartAttemptChanged(),
        onAuthAttemptChanged: (attempt) => {
          const pending = this.pendingAuthorizations.get(gunCode)
          if (!attempt || pending?.generation !== attempt.generation ||
            pending.connectionEpoch !== this.connectionEpoch) {
            if (pending) this.retireAuthorization(gunCode, pending)
            else this.pendingAuthorizations.delete(gunCode)
          }
        },
        scenarioParameters: () => options.scenarioController?.runtimeParameters(this.scenarioTarget(gunCode)),
        scenarioAmountLimit4: () => options.scenarioController?.activeAmountLimit4(this.scenarioTarget(gunCode)),
        send: async (message) => {
          const authorization = message.type === MessageType.PILE_START_REQUEST
            ? this.gun(gunCode).gunState.authAttempt
            : undefined
          const connectionEpoch = this.connectionEpoch
          const sequence = await this.send(gunCode, message)
          if (sequence !== undefined && authorization && connectionEpoch === this.connectionEpoch &&
            this.gun(gunCode).gunState.authAttempt?.generation === authorization.generation) {
            if (this.authorizationSequenceRetired(gunCode, sequence)) {
              this.rejectedAuthorizationSequences.add(gunCode)
              await this.gun(gunCode).dispatch({
                type: 'cancelAuthorization', now: this.now(), reason: 'sequence-reused-before-timeout',
              })
              return
            }
            this.pendingAuthorizations.set(gunCode, {
              sequence, generation: authorization.generation, connectionEpoch,
            })
          }
        },
        sendBatch: (messages) => this.sendBatch(gunCode, messages),
        respond: (sequence, message) => this.writeResponse(sequence, message),
        onBill: (bill) => this.persistAndSendBill(gunCode, bill),
        onChargingStarted: options.powerLossCheckpoints ? (gun, at) => {
          const signal = this.lifecycleController.signal
          return this.savePowerLossCheckpoints([gun], signal, at).catch((error: unknown) => {
            if (!signal.aborted) this.logError(error)
          })
        } : undefined,
        onEvent: ({ event }) => this.recordEvent({
          at: event.at, direction: 'error', detail: `${event.kind}${event.detail ? `: ${event.detail}` : ''}`,
        }),
      }))
    }
  }

  get billingModelValid(): boolean {
    return this._billingModelValid
  }

  get protocolEvents(): readonly ProtocolRuntimeEvent[] {
    return this.eventRing.map((event) => ({ ...event }))
  }

  get billTimerCount(): number {
    return this.billTimers.size
  }

  platformSettingsSnapshot(): PlatformSettingsSnapshot & { readonly localSettings: LocalSettingsSnapshot; readonly effectiveClock: number } {
    const settings = this.platformSettings.snapshot()
    const localSettings = this.localSettingsSnapshot()
    const effectiveClock = this.now() + settings.platformClockOffsetMs + localSettings.effective.testClockOffsetMs
    return Object.freeze({ ...settings, localSettings, effectiveClock })
  }

  platformQrCodeForGun(gunCode: string) {
    return this.platformSettings.qrCodeForGun(gunCode)
  }

  updateLocalSettings(input: { readonly ratedPowerWatts?: bigint; readonly testClockOffsetMs?: number }): LocalSettingsSnapshot {
    if (input.ratedPowerWatts !== undefined && (input.ratedPowerWatts <= 0n || input.ratedPowerWatts > BigInt(Number.MAX_SAFE_INTEGER)))
      throw new RangeError('ratedPowerWatts must be a positive scaled integer')
    if (input.testClockOffsetMs !== undefined && !Number.isSafeInteger(input.testClockOffsetMs))
      throw new RangeError('testClockOffsetMs must be a safe integer')
    const base = this.pendingLocalSettings ?? this.effectiveLocalSettings
    const next = {
      ratedPowerWatts: input.ratedPowerWatts ?? base.ratedPowerWatts,
      testClockOffsetMs: input.testClockOffsetMs ?? base.testClockOffsetMs,
    }
    validateCombinedClockOffset(this.now(), this.platformSettings.platformClockOffsetMs, next.testClockOffsetMs)
    if ([...this.guns.values()].some((gun) => gun.hasActiveAttemptOrSettlementEffects)) {
      this.pendingLocalSettings = next
    } else {
      this.applyLocalSettings(next)
    }
    return this.localSettingsSnapshot()
  }

  private localSettingsSnapshot(): LocalSettingsSnapshot {
    const serialize = (value: EffectiveLocalSettings) => Object.freeze({
      ratedPowerWatts: String(value.ratedPowerWatts), testClockOffsetMs: value.testClockOffsetMs,
    })
    return Object.freeze({
      effective: serialize(this.effectiveLocalSettings),
      ...(this.pendingLocalSettings ? { pending: serialize(this.pendingLocalSettings) } : {}),
    })
  }

  private applyLocalSettings(next: EffectiveLocalSettings): void {
    this.effectiveLocalSettings = { ...next }
    this.pendingLocalSettings = undefined
    for (const gun of this.guns.values()) gun.updateLocalSettings(next)
  }

  private onStartAttemptChanged(): void {
    if (!this.pendingLocalSettings) return
    if ([...this.guns.values()].some((gun) => gun.hasActiveAttemptOrSettlementEffects)) return
    this.applyLocalSettings(this.pendingLocalSettings)
  }

  async manualResendBill(transactionKey: string): Promise<boolean> {
    const generation = this.lifecycleGeneration
    const signal = this.lifecycleController.signal
    if (!this.started) return false
    const flight = (async (): Promise<boolean> => {
      for (let conflict = 0; conflict < 8; conflict += 1) {
        this.assertStartCurrent(generation, signal)
        const current = this.billRepository.read(transactionKey)
        if (!current || !['pending', 'rejected', 'exhausted'].includes(current.status)) return false
        const requested = advanceBillRetry(current, { type: 'manualResend', now: Math.max(this.now(), current.bill.createdAt) })
        const send = requested.effects.find((effect) => effect.type === 'send')
        if (!send) return false
        if (!await this.billRepository.compareAndSet(requested.state, current, signal)) continue
        this.assertStartCurrent(generation, signal)
        this.applyBillTransition(current, requested, generation, 'preserve-pending')
        try {
          await this.writeActiveRaw(send.message, signal)
          this.assertStartCurrent(generation, signal)
          await this.advanceAndPersist(transactionKey, (latest) => advanceBillRetry(latest, {
            type: 'writeSucceeded', now: Math.max(this.now(), latest.bill.createdAt), mode: 'manual',
          }), generation, 'preserve-pending')
          return true
        } catch (error) {
          if (!this.started || generation !== this.lifecycleGeneration || signal.aborted) throw error
          await this.advanceAndPersist(transactionKey, (latest) => advanceBillRetry(latest, {
            type: 'writeFailed', now: Math.max(this.now(), latest.bill.createdAt), mode: 'manual', reason: String(error),
          }), generation, 'preserve-pending')
          throw error
        }
      }
      throw new Error(`Bill CAS conflict limit reached for ${transactionKey}`)
    })()
    return this.trackRuntimeOperation(flight)
  }

  disconnectNetwork(): Promise<void> {
    if (!this.started) return Promise.resolve()
    if (this.manualNetworkStop) return this.manualNetworkStop
    const stop = this.transport.stop(this.lifecycleController.signal)
    this.onDisconnected()
    const settlement = this.disconnectSettlementFlight
    this.manualNetworkStop = this.trackRuntimeOperation(stop.then(async () => {
      // Recovery retries any settlement whose persist or offline write failed.
      await settlement?.catch(() => undefined)
    }))
    return this.manualNetworkStop
  }

  async recoverNetwork(): Promise<void> {
    const stop = this.manualNetworkStop
    if (!stop) return
    const signal = this.lifecycleController.signal
    await stop
    if (signal.aborted || this.manualNetworkStop !== stop) return
    this.manualNetworkStop = undefined
    try {
      await this.trackRuntimeOperation(this.transport.start(signal))
      if (!this.usesPostLoginRecovery) await this.onlineRecoveryFlight
    } catch (error) {
      if (!signal.aborted && !this.manualNetworkStop) this.manualNetworkStop = Promise.resolve()
      throw error
    }
  }

  start(): Promise<void> {
    if (this.stopFlight && this.queuedStartFlight) return this.queuedStartFlight
    if (!this.stopFlight && this.startFlight) return this.startFlight
    if (this.started && !this.stopFlight) return Promise.resolve()
    const queuedAfterStop = this.stopFlight !== undefined
    const flight = this.enqueueLifecycle(async () => {
      if (this.started) return
      this.lifecycleController = new AbortController()
      this.manualNetworkStop = undefined
      this.lifecycleGeneration += 1
      const generation = this.lifecycleGeneration
      const signal = this.lifecycleController.signal
      this.started = true
      try {
        await this.billRepository.initialize(signal)
        this.assertStartCurrent(generation, signal)
        this.billRetries.clear()
        for (const state of this.billRepository.list()) this.billRetries.set(state.transactionKey, state)
        this.pendingSettlementBills.clear()
        for (const state of this.billRepository.listStagedSettlements?.() ?? []) {
          this.pendingSettlementBills.set(state.transactionKey, state)
        }
        await this.restorePowerLossBills(generation, signal)
        this.assertStartCurrent(generation, signal)
        this.bindListeners()
        await this.transport.start(signal)
        this.assertStartCurrent(generation, signal)
        if (!this.usesPostLoginRecovery) await this.onlineRecoveryFlight
        this.assertStartCurrent(generation, signal)
        if (this.options.powerLossCheckpoints) this.schedulePowerLossCheckpoint(generation)
        this.options.onStarted?.(this)
      } catch (error) {
        if (this.stopFlight) throw error
        this.started = false
        this.lifecycleGeneration += 1
        this.lifecycleController.abort(new Error('Pile runtime start failed'))
        this.clearRuntimeTimers()
        this.unbindListeners()
        const cleanupResults = await Promise.allSettled([
          Promise.resolve().then(() => this.transport.stop(this.lifecycleController.signal)),
          Promise.resolve().then(() => this.billRepository.close?.(this.lifecycleController.signal)),
          Promise.resolve().then(() => this.options.onStopped?.(this)),
        ])
        const failures = [error, ...cleanupResults
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
          .map(({ reason }) => reason)]
        if (failures.length === 1) throw error
        throw new AggregateError(failures, 'Pile runtime start and cleanup failed', { cause: error })
      }
    })
    this.startFlight = flight
    if (queuedAfterStop) this.queuedStartFlight = flight
    const clear = (): void => {
      if (this.startFlight === flight) this.startFlight = undefined
      if (this.queuedStartFlight === flight) this.queuedStartFlight = undefined
    }
    void flight.then(clear, clear)
    return flight
  }

  stop(): Promise<void> {
    if (this.stopFlight) return this.stopFlight
    if (!this.started && !this.startFlight) return Promise.resolve()
    const shutdownController = new AbortController()
    const timeoutError = new Error(`Pile runtime shutdown timed out after ${this.shutdownTimeoutMs}ms`)
    let timeoutHandle: unknown
    const deadline = new Promise<'TIMEOUT'>((resolve) => {
      timeoutHandle = this.scheduler.set(() => {
        shutdownController.abort(timeoutError)
        resolve('TIMEOUT')
      }, this.shutdownTimeoutMs)
    })
    const finalCheckpoint = this.started && this.options.powerLossCheckpoints
      ? this.savePowerLossCheckpoints(this.guns.values(), shutdownController.signal)
      : undefined
    void finalCheckpoint?.catch(() => undefined)
    this.started = false
    this.lifecycleGeneration += 1
    this.lifecycleController.abort(new Error('Pile runtime is stopping'))
    this.clearRuntimeTimers()
    this.unbindListeners()
    let cleanupStarted = false
    const cleanup = this.enqueueLifecycle(async () => {
      if (!this.started && !this.listenersBound) return
      this.started = false
      this.lifecycleGeneration += 1
      this.lifecycleController.abort(new Error('Pile runtime is stopping'))
      this.clearRuntimeTimers()
      this.unbindListeners()
    }).then(async () => {
      cleanupStarted = true
      const failures: unknown[] = []
      const ownedFlights = [
        ...(this.disconnectSettlementFlight ? [this.disconnectSettlementFlight] : []),
        ...this.settlementPersistenceFlights.values(),
        ...this.runtimeOperationFlights,
        ...this.frameLogFlights,
      ]
      const observe = (operation: Promise<unknown>): Promise<void> => operation.then(
        () => undefined,
        (error: unknown) => { failures.push(error) },
      )
      const operations = [
        observe(Promise.resolve().then(() => this.transport.stop(shutdownController.signal))),
        ...ownedFlights.map((owned) => observe(Promise.resolve(owned))),
        ...(finalCheckpoint ? [observe(finalCheckpoint)] : []),
        observe(Promise.resolve().then(() => this.billRepository.close?.(shutdownController.signal))),
        observe(Promise.resolve().then(() => this.options.onStopped?.(this))),
      ]
      const result = await Promise.race([Promise.all(operations).then(() => 'SETTLED' as const), deadline])
      if (this.frameLogFailureCount > 0 && this.frameLogFirstFailure) {
        failures.push(new Error(`Frame log failed ${this.frameLogFailureCount} time(s): ${this.frameLogFirstFailure.message}`, { cause: this.frameLogFirstFailure }))
      }
      if (this.frameLogDropped > 0) failures.push(new Error(`Frame log queue dropped ${this.frameLogDropped} frames`))
      this.frameLogFirstFailure = undefined
      this.frameLogFailureCount = 0
      this.frameLogDropped = 0
      if (result === 'TIMEOUT') {
        failures.push(timeoutError)
        this.frameLogEpoch += 1
        this.settlementPersistenceFlights.clear()
        this.runtimeOperationFlights.clear()
        this.frameLogFlights.clear()
      }
      this.clearRuntimeTimers()
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'Pile runtime shutdown failed')
    })
    this.lifecycleTail = cleanup.then(() => undefined, () => undefined)
    const flight = Promise.race([
      cleanup,
      deadline.then(() => cleanupStarted ? cleanup : Promise.reject(timeoutError)),
    ]).finally(() => this.scheduler.clear(timeoutHandle))
    this.stopFlight = flight
    const clear = (): void => { if (this.stopFlight === flight) this.stopFlight = undefined }
    void flight.then(clear, clear)
    return flight
  }

  private unbindListeners(): void {
    if (!this.listenersBound) return
    this.transport.off('frame', this.onFrameListener)
    this.transport.off('online', this.onOnlineListener)
    this.transport.off('recovering', this.onRecoveringListener)
    this.transport.off('protocolError', this.onProtocolErrorListener)
    this.transport.off('protocolFrame', this.onProtocolFrameListener)
    this.listenersBound = false
  }

  async beginAuthorization(gunCode: GunCode, method: 'card' | 'vin', credential: Buffer | string): Promise<boolean> {
    if (!this._billingModelValid) return false
    const gun = this.guns.get(gunCode)
    if (!gun) return false
    this.rejectedAuthorizationSequences.delete(gunCode)
    const accepted = await gun.dispatch({
      type: 'beginAuthorization',
      now: this.now(),
      method,
      request: {
        pileCode: this.options.pileCode,
        gunCode,
        startMethod: method === 'card' ? 1 : 3,
        passwordRequired: 0,
        physicalCard: Buffer.isBuffer(credential) ? normalizePhysicalCard(credential) : Buffer.alloc(8),
        passwordMd5: Buffer.alloc(16),
        vin: typeof credential === 'string' ? credential : '',
      },
    })
    const sequenceRejected = this.rejectedAuthorizationSequences.delete(gunCode)
    return accepted && !sequenceRejected
  }

  async takeGun(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'takeGun', now: this.now() })
  }

  async returnGun(gunCode: GunCode): Promise<boolean> {
    return this.gun(gunCode).dispatch({ type: 'returnGun', now: this.now() })
  }

  async plugIn(gunCode: GunCode): Promise<boolean> {
    const gun = this.gun(gunCode)
    const deferredTransactionId = gun.gunState.phase === 'waiting-for-plug'
      ? gun.gunState.startAttempt?.transactionId
      : undefined
    const accepted = await gun.dispatch({ type: 'plugIn', now: this.now() })
    if (accepted && deferredTransactionId) {
      const current = gun.gunState
      const response = current.transactionLedger.find(({ transactionId }) =>
        transactionId.equals(deferredTransactionId))?.remoteResponse
      if (current.phase === 'starting' &&
        current.startAttempt?.transactionId.equals(deferredTransactionId) &&
        response?.result === 1 && response.failureReason === 0) {
        await gun.dispatch({
          type: 'enterCharging', now: this.now(), expectedTransactionId: deferredTransactionId,
        })
      }
    }
    return accepted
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

  async applyScenarioFault(gunId: string, fault: ScenarioFault): Promise<'APPLIED' | 'REJECTED'> {
    const gun = this.guns.get(gunId as GunCode)
    if (!gun) return 'REJECTED'
    if (fault.type === 'EMERGENCY_STOP')
      return await this.emergencyStop(gunId as GunCode) ? 'APPLIED' : 'REJECTED'
    if (fault.type === 'START_FAILURE') {
      const reason = fault.reason === 'number-mismatch' ? 'other' : (fault.reason ?? 'device-fault')
      if (fault.timing === 'IMMEDIATE' && gun.gunState.phase === 'starting')
        return await gun.dispatch({ type: 'startupFailed', now: this.now(), failure: reason }) ? 'APPLIED' : 'REJECTED'
      const queue = this.scenarioStartFailures.get(gunId as GunCode) ?? []
      queue.push(structuredClone(fault))
      this.scenarioStartFailures.set(gunId as GunCode, queue)
      return 'APPLIED'
    }
    if (fault.type === 'CHARGING_ABORT') {
      if (['device-fault', 'module-fault', 'temperature', 'electronic-lock'].includes(fault.reason))
        return await this.setFault(gunId as GunCode, fault.reason as GunFault) ? 'APPLIED' : 'REJECTED'
      if (fault.reason === 'emergency-stop')
        return await this.emergencyStop(gunId as GunCode) ? 'APPLIED' : 'REJECTED'
      if (gun.gunState.phase === 'starting')
        return await gun.dispatch({ type: 'startupFailed', now: this.now(), failure: fault.reason as StartupFailure }) ? 'APPLIED' : 'REJECTED'
      if (gun.gunState.phase === 'charging' && isBmsTimeout(fault.reason))
        return await gun.dispatch({ type: 'stopCharging', now: this.now(), cause: fault.reason }) ? 'APPLIED' : 'REJECTED'
      return 'REJECTED'
    }
    return 'APPLIED'
  }

  async stopScenarioTarget(gunId: string, cause: ScenarioStopCause): Promise<boolean> {
    const gun = this.guns.get(gunId as GunCode)
    if (!gun) return false
    const gunCode = gunId as GunCode
    const activeKey = gun.gunState.startAttempt?.transactionId.toString('hex')
    if (activeKey) this.scenarioStopTransactions.set(gunCode, activeKey)
    const transactionKey = activeKey ?? this.scenarioStopTransactions.get(gunCode)
    if (!transactionKey) return false
    try {
      if (['charging', 'settlement-pending'].includes(gun.gunState.phase)) await gun.stopAndWait(cause)
    } catch (error) {
      const persisted = this.billRepository.read(transactionKey)
      if (gun.gunState.phase === 'idle' && persisted?.firstSentAt !== undefined) return true
      throw error
    }
    let persisted = this.billRepository.read(transactionKey)
    if (gun.gunState.phase === 'idle' && persisted?.firstSentAt === undefined && persisted?.status === 'pending') {
      await this.sendBill(persisted, this.lifecycleGeneration)
      persisted = this.billRepository.read(transactionKey)
    }
    const acknowledged = gun.gunState.phase === 'idle' && persisted?.firstSentAt !== undefined
    if (acknowledged) this.scenarioStopTransactions.delete(gunCode)
    return acknowledged
  }

  scenarioProgress(gunId: string): ScenarioProgressSnapshot | undefined {
    return this.guns.get(gunId as GunCode)?.scenarioProgress()
  }

  applyScenarioSnapshots(updates: readonly { target: ScenarioTarget; parameters: ScenarioRuntimeParameters }[]): boolean {
    if (!this.canApplyScenarioSnapshots(updates)) return false
    this.commitScenarioSnapshots(updates)
    return true
  }

  canApplyScenarioSnapshots(updates: readonly { target: ScenarioTarget; parameters: ScenarioRuntimeParameters }[]): boolean {
    return updates.every(({ target }) => target.pileId === this.options.pileCode && this.guns.has(target.gunId as GunCode))
  }

  commitScenarioSnapshots(updates: readonly { target: ScenarioTarget; parameters: ScenarioRuntimeParameters }[]): void {
    for (const { target, parameters } of updates) {
      const result = this.gun(target.gunId as GunCode).applyScenario(parameters)
      if (result === 'NEXT_ORDER_FIELDS_DEFERRED') {
        const flight = Promise.resolve(this.options.eventLog?.appendBusinessEvent({
          timestamp: this.now(), kind: 'scenario-next-order-fields-deferred',
          pileId: target.pileId, gunId: target.gunId, result,
        })).then(() => undefined)
        this.trackRuntimeOperation(flight)
      }
    }
  }

  snapshot(options: { readonly force?: boolean } = {}): { readonly at: number; readonly guns: readonly ReturnType<GunRuntime['snapshot']>[] } | undefined {
    const now = this.now()
    if (!options.force && now - this.lastSnapshotAt < (this.options.snapshotIntervalMs ?? 250)) return undefined
    this.lastSnapshotAt = now
    return { at: now, guns: [...this.guns.values()].map((gun) => gun.snapshot()) }
  }

  get frameLogStatus(): { readonly pending: number; readonly dropped: number; readonly failures: number } {
    return { pending: this.frameLogFlights.size, dropped: this.frameLogDropped, failures: this.frameLogFailureCount }
  }

  private async onOnline(transportSignal?: AbortSignal): Promise<void> {
    const generation = this.lifecycleGeneration
    const lifecycleSignal = this.lifecycleController.signal
    const signal = transportSignal
      ? AbortSignal.any([transportSignal, lifecycleSignal])
      : lifecycleSignal
    const assertCurrent = (): void => this.assertLifecycleCurrent(generation, signal)
    const whileCurrent = <T>(operation: () => T): T => {
      assertCurrent()
      const result = operation()
      assertCurrent()
      return result
    }
    assertCurrent()
    const settlement = this.disconnectSettlementFlight
    if (settlement) {
      try {
        await settlement
      } catch (error) {
        this.logError(new Error('Disconnect settlement failed before recovery', { cause: error }))
      } finally {
        if (this.disconnectSettlementFlight === settlement) this.disconnectSettlementFlight = undefined
      }
    }
    assertCurrent()
    await this.persistPendingSettlements(signal)
    assertCurrent()
    this._billingModelValid = false
    this.modelRequestOutstanding = false
    for (const gun of this.guns.values()) gun.updateConnected(true)
    const coordinator = new RecoveryCoordinator({
      now: () => whileCurrent(() => this.now()),
      listPendingBills: () => whileCurrent(
        () => this.billRepository.list().filter((state) => state.status === 'pending'),
      ),
      readBill: (transactionKey) => whileCurrent(() => this.billRepository.read(transactionKey)),
      persistBill: async (state, expected) => {
        assertCurrent()
        const persisted = await this.billRepository.compareAndSet(state, expected, signal)
        assertCurrent()
        if (persisted) this.billRetries.set(state.transactionKey, state)
        return persisted
      },
      restoreBillTimer: (effect) => whileCurrent(() => {
        const state = this.billRepository.read(effect.transactionKey)
        if (state) this.restoreBill(state)
      }),
      listActiveGuns: () => whileCurrent(
        () => [...this.guns.entries()]
          .filter(([, gun]) => gun.gunState.phase === 'charging')
          .map(([id]) => ({ id, pileType: this.options.pileType })),
      ),
      messages: {
        realtime: ({ id }) => whileCurrent(() => this.gun(id as GunCode).realtimeMessage()),
        dcDemand: ({ id }) => whileCurrent(() => this.gun(id as GunCode).dcDemandMessage()),
        dcInformation: ({ id }) => whileCurrent(() => this.gun(id as GunCode).dcInformationMessage()),
        rateVerification: () => whileCurrent(() => ({
            type: MessageType.BILLING_MODEL_VERIFY_REQUEST,
            body: { pileCode: this.options.pileCode, modelCode: this.options.billingModel.modelCode },
        })),
      },
      write: async (message, operationSignal) => {
        assertCurrent()
        await this.writeActiveRaw(message, operationSignal)
        assertCurrent()
      },
      resumePeriodicTimers: () => whileCurrent(() => {
        for (const gun of this.guns.values()) {
          gun.startPeriodic()
          void gun.sendRealtime().catch((error: unknown) => this.logError(error))
        }
      }),
    })
    const result = await coordinator.recover(signal)
    assertCurrent()
    if (!result.completed) throw result.error ?? new Error(`Recovery stopped at ${result.stage}`)
  }

  private onDisconnected(): void {
    this._billingModelValid = false
    this.connectionEpoch += 1
    this.pendingAuthorizations.clear()
    this.retiredAuthorizationSequences.clear()
    this.rejectedAuthorizationSequences.clear()
    for (const timer of this.billTimers.values()) this.scheduler.clear(timer)
    this.billTimers.clear()
    const gunsToSettle: GunRuntime[] = []
    for (const gun of this.guns.values()) {
      gun.updateConnected(false)
      gun.stopPeriodic()
      if (gun.gunState.authAttempt) {
        void gun.dispatch({
          type: 'cancelAuthorization', now: this.now(), reason: 'connection-lost',
        }).catch((error: unknown) => this.logError(error))
      }
      if (this.options.disconnectPolicy === 'STOP_IMMEDIATELY' && gun.gunState.phase === 'charging') {
        gunsToSettle.push(gun)
      }
    }
    if (gunsToSettle.length > 0) {
      const prior = this.disconnectSettlementFlight ?? Promise.resolve()
      this.disconnectSettlementFlight = prior.catch(() => undefined).then(async () => {
        await Promise.all(gunsToSettle.map((gun) =>
          gun.dispatch({ type: 'stopCharging', now: this.now(), cause: 'disconnect' })
            .catch((error: unknown) => { this.logError(error); throw error }),
        ))
      })
      void this.disconnectSettlementFlight.catch(() => undefined)
    }
  }

  private async onFrame(frame: DecodedFrame): Promise<void> {
    const receivedAt = this.now()
    if (!this.transport.protocolFrameEvents) {
      this.recordEvent({ at: receivedAt, direction: 'in', type: frame.type, sequence: frame.sequence })
    }
    if ([
      MessageType.PLATFORM_BALANCE_UPDATE, MessageType.WORK_SETTING,
      MessageType.TIME_SETTING, MessageType.BILLING_MODEL_SETTING, MessageType.QR_CODE_SETTING,
    ].includes(frame.type as never)) {
      const current = this.platformSettingTail.catch(() => undefined).then(() => this.onPlatformSettingFrame(frame, receivedAt))
      this.platformSettingTail = current.then(() => undefined, () => undefined)
      await current
      return
    }
    if (
      frame.type === MessageType.BILLING_MODEL_VERIFY_RESPONSE ||
      frame.type === MessageType.BILLING_MODEL_RESPONSE
    ) {
      try {
        await this.onBillingModelFrame(frame)
      } catch (error) {
        this._billingModelValid = false
        this.logError(error, frame)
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
        if (!this.hasGun(request.pileCode, request.gunCode)) {
          await this.writeResponse(frame.sequence, {
            type: MessageType.REMOTE_START_RESPONSE,
            body: { ...request, result: 0, failureReason: 1 },
          })
          return
        }
        const gun = this.matchGun(request.pileCode, request.gunCode)
        const queuedFailure = this.scenarioStartFailures.get(request.gunCode)?.[0]
        if (queuedFailure?.reason === 'number-mismatch') {
          this.takeScenarioStartFailure(request.gunCode)
          await this.writeResponse(frame.sequence, {
            type: MessageType.REMOTE_START_RESPONSE,
            body: { ...request, result: 0, failureReason: 1 },
          })
          return
        }
        if (queuedFailure?.reason && isRemoteStartFailure(queuedFailure.reason)) {
          this.takeScenarioStartFailure(request.gunCode)
          const policy = remoteStartFailure(queuedFailure.reason)
          await this.writeResponse(frame.sequence, {
            type: MessageType.REMOTE_START_RESPONSE,
            body: { ...request, result: 0, failureReason: policy.failureReason },
          })
          return
        }
        if (!this._billingModelValid) {
          await this.writeResponse(frame.sequence, {
            type: MessageType.REMOTE_START_RESPONSE,
            body: { ...request, result: 0, failureReason: 3 },
          })
          return
        }
        await gun.dispatch({ type: 'remoteStart', now: this.now(), request }, frame.sequence)
        const failure = this.takeScenarioStartFailure(request.gunCode)
        if (failure) await gun.dispatch({
          type: 'startupFailed', now: this.now(),
          failure: failure.reason === 'number-mismatch' ? 'other' : (failure.reason ?? 'device-fault'),
        })
        const current = gun.gunState
        const response = current.transactionLedger.find(({ transactionId }) => transactionId.equals(request.transactionId))?.remoteResponse
        if (!failure && current.phase === 'starting' &&
          current.startAttempt?.transactionId.equals(request.transactionId) &&
          response?.result === 1 && response.failureReason === 0) {
          await gun.dispatch({
            type: 'enterCharging', now: this.now(), expectedTransactionId: request.transactionId,
          })
        }
        return
      }
      if (frame.type === MessageType.PLATFORM_START_RESPONSE) {
        const response = platformStartResponseCodec.decode(frame.body)
        const gun = this.matchGun(response.pileCode, response.gunCode)
        const pending = this.pendingAuthorizations.get(response.gunCode)
        const attempt = gun.gunState.authAttempt
        if (attempt && pending?.sequence === frame.sequence && pending.generation === attempt.generation &&
          pending.connectionEpoch === this.connectionEpoch) {
          this.retireAuthorization(response.gunCode, pending)
          const accepted = await gun.dispatch({
            type: 'authorizationResponse', now: this.now(), generation: attempt.generation, response,
          })
          if (accepted && gun.gunState.phase === 'starting') {
            await gun.dispatch({
              type: 'enterCharging', now: this.now(), expectedTransactionId: response.transactionId,
            })
          }
        }
        return
      }
      if (frame.type === MessageType.REMOTE_STOP_REQUEST) {
        const request = remoteStopRequestCodec.decode(frame.body)
        if (!this.hasGun(request.pileCode, request.gunCode)) {
          await this.writeResponse(frame.sequence, {
            type: MessageType.REMOTE_STOP_RESPONSE,
            body: { ...request, result: 0, failureReason: 1 },
          })
          return
        }
        await this.matchGun(request.pileCode, request.gunCode).dispatch({
          type: 'remoteStop', now: this.now(), request,
        }, frame.sequence)
        return
      }
      if (frame.type === MessageType.TRANSACTION_CONFIRMATION) {
        const confirmation = transactionConfirmationCodec.decode(frame.body)
        const key = confirmation.transactionId.toString('hex')
        await this.advanceAndPersist(key, (state) => advanceBillRetry(state, {
          type: 'confirmation', now: Math.max(this.now(), state.bill.createdAt), result: confirmation.result,
        }))
      }
    } catch (error) {
      this.logError(error, frame)
    }
  }

  private async onPlatformSettingFrame(frame: DecodedFrame, receivedAt: number): Promise<void> {
    let response: { readonly type: number; readonly body: object }
    try {
      if (frame.type === MessageType.PLATFORM_BALANCE_UPDATE) {
        const request = platformBalanceUpdateCodec.decode(frame.body)
        const applied = this.platformSettings.applyBalance(request, receivedAt, frame.body)
        response = { type: MessageType.PILE_BALANCE_RESPONSE, body: {
          pileCode: this.options.pileCode, physicalCard: request.physicalCard, result: applied ? 0 : 1,
        } }
      } else if (frame.type === MessageType.WORK_SETTING) {
        const request = workSettingCodec.decode(frame.body)
        const applied = this.platformSettings.applyWork(request, receivedAt, frame.body)
        if (applied) {
          const appliedAt = this.now()
          for (const gun of this.guns.values()) await gun.updatePlatformSettings({
            workAllowed: request.permission === 1, powerPercent: request.powerPercent,
          }, appliedAt)
        }
        response = { type: MessageType.WORK_RESPONSE, body: {
          pileCode: this.options.pileCode, result: applied ? 0 : 1,
        } }
      } else if (frame.type === MessageType.TIME_SETTING) {
        const request = timeSettingCodec.decode(frame.body)
        const offset = request.time.getTime() - receivedAt
        validateCombinedClockOffset(receivedAt, offset, this.effectiveLocalSettings.testClockOffsetMs)
        const applied = this.platformSettings.applyTime(request, receivedAt, frame.body, offset)
        if (applied) for (const gun of this.guns.values()) await gun.updatePlatformSettings({ platformClockOffsetMs: offset }, receivedAt)
        response = { type: MessageType.TIME_RESPONSE, body: {
          pileCode: this.options.pileCode, time: request.time,
        } }
      } else if (frame.type === MessageType.QR_CODE_SETTING) {
        const request = qrCodeSettingCodec.decode(frame.body)
        const applied = this.platformSettings.applyQrCode(request, receivedAt, frame.body)
        response = { type: MessageType.QR_CODE_RESPONSE, body: { pileCode: this.options.pileCode, result: applied ? 0 : 1 } }
      } else {
        const request = billingModelSettingCodec.decode(frame.body)
        const applied = this.platformSettings.applyBillingModel(request, receivedAt, frame.body)
        if (applied) for (const gun of this.guns.values()) await gun.updatePlatformSettings({
          billingModel: this.platformSettings.effectiveBillingModel,
        }, receivedAt)
        response = { type: MessageType.BILLING_MODEL_SETTING_RESPONSE, body: {
          pileCode: this.options.pileCode, result: applied ? 0 : 1,
        } }
      }
    } catch (error) {
      this.platformSettings.recordFailure(frame.type as 0x42 | 0x52 | 0x56 | 0x58 | 0xf0, receivedAt, frame.body, error)
      if (frame.type === MessageType.PLATFORM_BALANCE_UPDATE) {
        response = { type: MessageType.PILE_BALANCE_RESPONSE, body: {
          pileCode: this.options.pileCode,
          physicalCard: frame.body.length >= 16 ? Buffer.from(frame.body.subarray(8, 16)) : Buffer.alloc(8), result: 1,
        } }
      } else if (frame.type === MessageType.WORK_SETTING) {
        response = { type: MessageType.WORK_RESPONSE, body: { pileCode: this.options.pileCode, result: 1 } }
      } else if (frame.type === MessageType.TIME_SETTING) {
        response = { type: MessageType.TIME_RESPONSE, body: { pileCode: this.options.pileCode, time: new Date(receivedAt) } }
      } else if (frame.type === MessageType.QR_CODE_SETTING) {
        response = { type: MessageType.QR_CODE_RESPONSE, body: { pileCode: this.options.pileCode, result: 1 } }
      } else {
        response = { type: MessageType.BILLING_MODEL_SETTING_RESPONSE, body: { pileCode: this.options.pileCode, result: 1 } }
      }
    }
    // Rejected downlinks also add a history entry, without replacing the effective values.
    this.notifyPlatformSettingsChanged()
    await this.writeResponse(frame.sequence, response)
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
          await this.writeActiveRaw({ type: MessageType.BILLING_MODEL_REQUEST, body: { pileCode: this.options.pileCode } })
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
    this.platformSettings.applyBillingModel({ pileCode: this.options.pileCode, ...model, periods: [...model.periods] }, Date.now(), frame.body, 0x0a)
    this.notifyPlatformSettingsChanged()
    this._billingModelValid = true
    this.modelRequestOutstanding = false
  }

  private matchGun(pileCode: PileCode, gunCode: GunCode): GunRuntime {
    if (pileCode !== this.options.pileCode) throw new Error('Platform message pile identity mismatch')
    const gun = this.guns.get(gunCode)
    if (!gun) throw new Error('Platform message gun identity mismatch')
    return gun
  }

  private hasGun(pileCode: PileCode, gunCode: GunCode): boolean {
    return pileCode === this.options.pileCode && this.guns.has(gunCode)
  }

  private gun(gunCode: GunCode): GunRuntime {
    const gun = this.guns.get(gunCode)
    if (!gun) throw new Error('Unknown gun')
    return gun
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private assertStartCurrent(generation: number, signal: AbortSignal): void {
    if (!this.started || generation !== this.lifecycleGeneration || signal.aborted)
      throw new Error('Pile runtime start was aborted or became stale')
  }

  private async send(gunCode: GunCode, message: PeriodicMessage | {
    readonly type: typeof MessageType.BILLING_MODEL_VERIFY_REQUEST
    readonly body: Parameters<typeof billingModelVerifyRequestCodec.encode>[0]
  } | {
    readonly type: typeof MessageType.BILLING_MODEL_REQUEST
    readonly body: Parameters<typeof billingModelRequestCodec.encode>[0]
  }): Promise<number | undefined> {
    const generation = this.lifecycleGeneration
    const codec = (codecMap as Readonly<Record<number, { encode(value: unknown): Buffer }>>)[message.type]
    if (!codec) throw new Error(`Unsupported message type 0x${message.type.toString(16)}`)
    if (message.type !== MessageType.TRANSACTION_RECORD) {
      return this.writeActiveRaw({ type: message.type, body: message.body } as PeriodicMessage, this.lifecycleController.signal, gunCode)
    }
    const transactionKey = message.body.transactionId.toString('hex')
    const prepared = this.preparedScenarioBills.get(transactionKey)
    if (prepared) this.preparedScenarioBills.delete(transactionKey)
    const records = prepared ?? [{
      record: message.body,
      model: this.options.billingModel,
      clockOffsetMs: 0,
      createdAt: this.now(),
    }]
    try {
      for (const bill of records) {
        const key = bill.record.transactionId.toString('hex')
        await this.writeActiveRaw({ type: MessageType.TRANSACTION_RECORD, body: bill.record }, this.lifecycleController.signal, gunCode)
        if (!this.started || generation !== this.lifecycleGeneration) return
        await this.advanceAndPersist(key, (state) => advanceBillRetry(state, {
          type: 'writeSucceeded', now: Math.max(this.now(), state.bill.createdAt), mode: 'automatic',
        }), generation)
      }
    } catch (error) {
      for (const bill of records) {
        const key = bill.record.transactionId.toString('hex')
        await this.advanceAndPersist(key, (state) => advanceBillRetry(state, {
          type: 'writeFailed', now: Math.max(this.now(), state.bill.createdAt), mode: 'automatic', reason: String(error),
        }), generation).catch((persistError: unknown) => this.logError(persistError))
      }
      throw error
    }
  }

  private async sendBatch(gunCode: GunCode, messages: readonly PeriodicMessage[]): Promise<void> {
    if (messages.length < 2 || messages.some(({ type }) => type === MessageType.TRANSACTION_RECORD)) {
      for (const message of messages) await this.send(gunCode, message)
      return
    }
    const target = this.scenarioTarget(gunCode)
    const requests = messages.map((message) => {
      const codec = (codecMap as Readonly<Record<number, { encode(value: unknown): Buffer }>>)[message.type]
      if (!codec) throw new Error(`Unsupported message type 0x${message.type.toString(16)}`)
      return {
        type: message.type,
        body: codec.encode(message.body),
        context: {
          pileId: target.pileId, gunId: target.gunId, type: message.type, role: 'ACTIVE' as const,
        },
      }
    })
    const fault = this.transport.writeActiveBatch
      ? this.options.scenarioController?.takeBatchTransportFault(
        target,
        requests.map(({ context }) => context),
      )
      : undefined
    if (fault && this.transport.writeActiveBatch) {
      const generation = this.lifecycleGeneration
      await this.transport.writeActiveBatch(requests, this.lifecycleController.signal, fault)
      if (!this.started || generation !== this.lifecycleGeneration) return
      return
    }
    for (const message of messages) await this.send(gunCode, message)
  }

  private async writeResponse(sequence: number, message: { readonly type: number; readonly body: object }): Promise<void> {
    const generation = this.lifecycleGeneration
    const codec = (codecMap as Readonly<Record<number, { encode(value: unknown): Buffer }>>)[message.type]
    if (!codec) throw new Error(`Unsupported response type 0x${message.type.toString(16)}`)
    const gunCode = ('gunCode' in message.body ? message.body.gunCode : this.options.gunCodes[0]) as GunCode
    const target = this.scenarioTarget(gunCode)
    const context: TransportWriteContext = {
      pileId: target.pileId, gunId: target.gunId, type: message.type, role: 'RESPONSE', sequence,
    }
    const fault = this.options.scenarioController?.takeTransportFault(target, context)
    await this.transport.writeResponse(sequence, message.type, codec.encode(message.body), this.lifecycleController.signal, fault, context)
    if (!this.started || generation !== this.lifecycleGeneration) return
    if (fault?.type === 'OMIT_FRAME') {
      this.recordOmittedFrame(context)
      return
    }
    if (!this.transport.protocolFrameEvents) {
      this.recordEvent({ at: this.now(), direction: 'out', type: message.type, sequence })
    }
  }

  private async persistAndSendBill(gunCode: GunCode, bill: BillRecord): Promise<void> {
    const generation = this.lifecycleGeneration
    const signal = this.lifecycleController.signal
    const originalKey = bill.record.transactionId.toString('hex')
    const target = this.scenarioTarget(gunCode)
    let prepared = [bill]
    if (this.options.scenarioController) {
      try {
        this.options.scenarioController.snapshot(target)
        prepared = await this.options.scenarioController.prepareBillRecords(target, bill)
      } catch (error) {
        if (!/not running/i.test(error instanceof Error ? error.message : String(error))) throw error
      }
    }
    this.preparedScenarioBills.set(originalKey, prepared)
    const unique = new Map(prepared.map((candidate) => [candidate.record.transactionId.toString('hex'), candidate]))
    for (const [key, candidate] of unique) {
      // Keep the active order linked if a test scenario deliberately rewrites the bill's ID.
      const settled = key === originalKey ? candidate : { ...candidate, originalTransactionKey: originalKey }
      const state = createBillRetryState(settled, this.options.billRetryStrategy ?? 'COMBINED')
      this.pendingSettlementBills.set(state.transactionKey, state)
      await this.runSettlementPersistence(state.transactionKey, async () => {
        this.assertLifecycleCurrent(generation, signal)
        await this.billRepository.stageSettlement?.(state, signal)
        this.assertLifecycleCurrent(generation, signal)
        await this.commitStagedSettlement(state, signal, generation)
      })
    }
  }

  private async savePowerLossCheckpoints(guns: Iterable<GunRuntime>, signal: AbortSignal, at = this.now()): Promise<void> {
    const repository = this.options.powerLossCheckpoints
    if (!repository) return
    const checkpoints: BillRetryState[] = []
    for (const gun of guns) {
      const bill = gun.powerLossBill(at)
      if (bill) checkpoints.push(createBillRetryState(bill, this.options.billRetryStrategy ?? 'COMBINED'))
    }
    await repository.save(checkpoints, signal)
  }

  private schedulePowerLossCheckpoint(generation: number): void {
    if (!this.started || generation !== this.lifecycleGeneration) return
    const signal = this.lifecycleController.signal
    const timer = this.scheduler.set(() => {
      if (this.powerLossCheckpointTimer !== timer || signal.aborted) return
      this.powerLossCheckpointTimer = undefined
      void this.savePowerLossCheckpoints(this.guns.values(), signal)
        .catch((error: unknown) => { if (!signal.aborted) this.logError(error) })
        .finally(() => this.schedulePowerLossCheckpoint(generation))
    }, POWER_LOSS_CHECKPOINT_INTERVAL_MS)
    this.powerLossCheckpointTimer = timer
  }

  private async restorePowerLossBills(generation: number, signal: AbortSignal): Promise<void> {
    const repository = this.options.powerLossCheckpoints
    if (!repository) return
    const checkpoints = await repository.load()
    if (checkpoints.length === 0) return
    const settledKeys = new Set<string>()
    for (const bills of [this.billRetries, this.pendingSettlementBills]) {
      for (const state of bills.values()) {
        settledKeys.add(state.transactionKey)
        if (state.bill.originalTransactionKey) settledKeys.add(state.bill.originalTransactionKey)
      }
    }
    for (const state of checkpoints) {
      this.assertLifecycleCurrent(generation, signal)
      // A final or durably staged settlement always wins over an earlier meter checkpoint.
      if (settledKeys.has(state.transactionKey)) continue
      const saved = await this.billRepository.compareAndSet(state, undefined, signal)
      this.assertLifecycleCurrent(generation, signal)
      const bill = saved ? state : this.billRepository.read(state.transactionKey)
      if (!bill) throw new Error(`Power-loss bill ${state.transactionKey} could not be persisted`)
      this.billRetries.set(state.transactionKey, bill)
    }
    await this.clearPowerLossCheckpoints(checkpoints.map(({ transactionKey }) => transactionKey), signal)
  }

  private async clearPowerLossCheckpoints(keys: readonly string[], signal: AbortSignal): Promise<void> {
    try { await this.options.powerLossCheckpoints?.clear(keys, signal) }
    catch (error) { if (!signal.aborted) this.logError(error) }
  }

  private async persistPendingSettlements(signal?: AbortSignal): Promise<void> {
    for (const state of this.billRepository.listStagedSettlements?.() ?? []) {
      this.pendingSettlementBills.set(state.transactionKey, state)
    }
    for (const [transactionKey, state] of this.pendingSettlementBills) {
      this.assertRecoveryCurrent(signal)
      const generation = this.lifecycleGeneration
      await this.runSettlementPersistence(transactionKey, () => this.commitStagedSettlement(state, signal, generation))
      this.assertRecoveryCurrent(signal)
    }
  }

  private async runSettlementPersistence(transactionKey: string, operation: () => Promise<void>): Promise<void> {
    const existing = this.settlementPersistenceFlights.get(transactionKey)
    if (existing) {
      try {
        await existing
        return
      } catch {
        if (this.settlementPersistenceFlights.get(transactionKey) === existing)
          this.settlementPersistenceFlights.delete(transactionKey)
      }
    }
    const flight = operation()
    this.settlementPersistenceFlights.set(transactionKey, flight)
    void flight.finally(() => {
      if (this.settlementPersistenceFlights.get(transactionKey) === flight) {
        this.settlementPersistenceFlights.delete(transactionKey)
      }
    }).catch(() => undefined)
    await flight
  }

  private async commitStagedSettlement(
    state: BillRetryState,
    signal = this.lifecycleController.signal,
    generation = this.lifecycleGeneration,
  ): Promise<void> {
    this.assertLifecycleCurrent(generation, signal)
    const persisted = await this.billRepository.compareAndSet(state, undefined, signal)
    this.assertLifecycleCurrent(generation, signal)
    const existing = this.billRepository.read(state.transactionKey)
    if (!persisted && !sameBillRetryState(existing, state)) {
      throw new Error(`Bill ${state.transactionKey} persistence conflicted during recovery`)
    }
    const recovered = existing ?? state
    await this.billRepository.clearStagedSettlement?.(state.transactionKey, signal)
    this.assertLifecycleCurrent(generation, signal)
    this.billRetries.set(state.transactionKey, recovered)
    this.pendingSettlementBills.delete(state.transactionKey)
    if (this.options.powerLossCheckpoints) {
      await this.clearPowerLossCheckpoints([state.bill.originalTransactionKey ?? state.transactionKey], signal)
    }
  }

  private assertRecoveryCurrent(signal?: AbortSignal): void {
    if (signal?.aborted) throw new DOMException('Recovery aborted', 'AbortError')
  }

  private assertLifecycleCurrent(generation: number, signal: AbortSignal): void {
    if (!this.started || generation !== this.lifecycleGeneration || signal.aborted)
      throw signal.reason instanceof Error ? signal.reason : new Error('Pile lifecycle mutation aborted')
  }

  private async sendBill(state: BillRetryState, generation: number): Promise<void> {
    const due = advanceBillRetry(state, { type: 'automaticSendDue', now: this.now() })
    const send = due.effects.find((effect) => effect.type === 'send')
    if (!send) return
    try {
      await this.writeActiveRaw(send.message)
      await this.advanceAndPersist(state.transactionKey, (latest) => advanceBillRetry(latest, {
        type: 'writeSucceeded', now: Math.max(this.now(), latest.bill.createdAt), mode: 'automatic',
      }), generation)
    } catch (error) {
      await this.advanceAndPersist(state.transactionKey, (latest) => advanceBillRetry(latest, {
        type: 'writeFailed', now: Math.max(this.now(), latest.bill.createdAt), mode: 'automatic', reason: String(error),
      }), generation).catch((persistError: unknown) => this.logError(persistError))
    }
  }

  private applyBillTransition(
    previous: BillRetryState,
    transition: ReturnType<typeof advanceBillRetry>,
    generation: number,
    timerPolicy: BillTimerPolicy = 'transition-effects',
  ): void {
    this.billRetries.set(previous.transactionKey, transition.state)
    const timer = this.billTimers.get(previous.transactionKey)
    const schedule = transition.effects.find((effect) => effect.type === 'schedule')
    const preservePending = timerPolicy === 'preserve-pending' && schedule === undefined &&
      transition.state.status === 'pending' && transition.state.nextRetryAt !== undefined
    if (!preservePending && timer !== undefined) {
      this.scheduler.clear(timer)
      if (this.billTimers.get(previous.transactionKey) === timer) {
        this.billTimers.delete(previous.transactionKey)
      }
    }
    if (schedule && this.started && generation === this.lifecycleGeneration) {
      this.restoreBill(transition.state, generation)
    } else if (preservePending && timer === undefined &&
      !this.automaticBillFlights.has(previous.transactionKey) &&
      this.started && generation === this.lifecycleGeneration) {
      this.restoreBill(transition.state, generation)
    }
  }

  private async advanceAndPersist(
    transactionKey: string,
    transition: (state: BillRetryState) => ReturnType<typeof advanceBillRetry>,
    generation = this.lifecycleGeneration,
    timerPolicy: BillTimerPolicy = 'transition-effects',
  ): Promise<void> {
    const signal = this.lifecycleController.signal
    if (!this.started || generation !== this.lifecycleGeneration) return
    for (let conflict = 0; conflict < 8; conflict += 1) {
      const current = this.billRepository.read(transactionKey)
      if (!current) return
      const next = transition(current)
      if (await this.billRepository.compareAndSet(next.state, current, signal)) {
        if (!this.started || generation !== this.lifecycleGeneration) return
        this.applyBillTransition(current, next, generation, timerPolicy)
        return
      }
    }
    throw new Error(`Bill CAS conflict limit reached for ${transactionKey}`)
  }

  private async writeActiveRaw(message: { readonly type: number; readonly body: unknown }, signal?: AbortSignal, explicitGunCode?: GunCode): Promise<number | undefined> {
    const generation = this.lifecycleGeneration
    const codec = (codecMap as Readonly<Record<number, { encode(value: unknown): Buffer }>>)[message.type]
    if (!codec) throw new Error(`Unsupported message type 0x${message.type.toString(16)}`)
    const bodyGunCode = typeof message.body === 'object' && message.body !== null && 'gunCode' in message.body
      ? (message.body as { gunCode: GunCode }).gunCode : undefined
    const gunCode = explicitGunCode ?? bodyGunCode
    if (gunCode && [MessageType.BMS_DEMAND, MessageType.BMS_INFORMATION].includes(message.type as never) &&
      this.options.scenarioController?.shouldOmitBms(this.scenarioTarget(gunCode), this.now())) return undefined
    const target = this.scenarioTarget(gunCode ?? this.options.gunCodes[0])
    const context: TransportWriteContext = {
      pileId: target.pileId, gunId: target.gunId, type: message.type, role: 'ACTIVE',
    }
    const fault = this.options.scenarioController?.takeTransportFault(target, context)
    const sequence = await this.transport.writeActive(
      message.type, codec.encode(message.body), signal ?? this.lifecycleController.signal, fault, context,
    )
    if (!this.started || generation !== this.lifecycleGeneration) return undefined
    if (fault?.type === 'OMIT_FRAME') {
      this.recordOmittedFrame({ ...context, sequence })
    } else if (!this.transport.protocolFrameEvents) {
      this.recordEvent({ at: this.now(), direction: 'out', type: message.type, sequence })
    }
    if (message.type === MessageType.REALTIME_DATA && gunCode) this.notifyRealtimeReported(gunCode)
    return sequence
  }

  private scenarioTarget(gunCode: GunCode) {
    return { pileId: this.options.pileCode, gunId: gunCode, pileType: this.options.pileType }
  }

  private recordOmittedFrame(context: TransportWriteContext): void {
    const frameType = `0x${context.type.toString(16).toUpperCase().padStart(2, '0')}`
    const direction = context.role === 'RESPONSE' ? '平台指令应答帧' : '桩主动发送帧'
    this.recordEvent({
      at: this.now(), direction: 'error', type: context.type, sequence: context.sequence,
      pileCode: context.pileId as PileCode, gunCode: context.gunId as GunCode,
      detail: `故障模拟漏发${direction} ${frameType}`,
    })
  }

  private takeScenarioStartFailure(gunCode: GunCode) {
    const queue = this.scenarioStartFailures.get(gunCode)
    const failure = queue?.shift()
    if (queue?.length === 0) this.scenarioStartFailures.delete(gunCode)
    return failure
  }

  private bindListeners(): void {
    if (this.listenersBound) return
    this.transport.on('frame', this.onFrameListener)
    if (!this.usesPostLoginRecovery) this.transport.on('online', this.onOnlineListener)
    this.transport.on('recovering', this.onRecoveringListener)
    this.transport.on('protocolError', this.onProtocolErrorListener)
    this.transport.on('protocolFrame', this.onProtocolFrameListener)
    this.listenersBound = true
  }

  private scheduleRemoteFrame(frame: DecodedFrame): Promise<void> {
    let gunCode: GunCode
    try {
      if (frame.type === MessageType.REMOTE_START_REQUEST) {
        gunCode = remoteStartRequestCodec.decode(frame.body).gunCode
      } else if (frame.type === MessageType.REMOTE_STOP_REQUEST) {
        gunCode = remoteStopRequestCodec.decode(frame.body).gunCode
      } else {
        return this.onFrame(frame)
      }
    } catch {
      return this.onFrame(frame)
    }
    if (frame.type === MessageType.REMOTE_START_REQUEST) {
      const stopBarrier = this.remoteStopTails.get(gunCode) ?? Promise.resolve()
      const flight = stopBarrier.catch(() => undefined).then(() => this.onFrame(frame))
      const flights = this.remoteStartFlights.get(gunCode) ?? new Set<Promise<void>>()
      flights.add(flight)
      this.remoteStartFlights.set(gunCode, flights)
      void flight.finally(() => {
        flights.delete(flight)
        if (flights.size === 0 && this.remoteStartFlights.get(gunCode) === flights)
          this.remoteStartFlights.delete(gunCode)
      }).catch(() => undefined)
      return flight
    }
    const priorStop = this.remoteStopTails.get(gunCode) ?? Promise.resolve()
    const starts = [...(this.remoteStartFlights.get(gunCode) ?? [])]
    const flight = Promise.all([
      priorStop.catch(() => undefined),
      ...starts.map((start) => start.catch(() => undefined)),
    ]).then(() => this.onFrame(frame))
    this.remoteStopTails.set(gunCode, flight)
    void flight.finally(() => {
      if (this.remoteStopTails.get(gunCode) === flight) this.remoteStopTails.delete(gunCode)
    }).catch(() => undefined)
    return flight
  }

  private authorizationSequenceRetired(gunCode: GunCode, sequence: number): boolean {
    if (!Number.isInteger(sequence) || sequence < 0 || sequence >= AUTH_SEQUENCE_SPACE) return true
    const retired = this.retiredAuthorizationSequences.get(gunCode)
    if (!retired) return false
    const now = this.now()
    for (const [candidate, expiresAt] of retired) {
      if (expiresAt <= now) retired.delete(candidate)
    }
    if (retired.size === 0) this.retiredAuthorizationSequences.delete(gunCode)
    return (retired.get(sequence) ?? 0) > now
  }

  private retireAuthorization(
    gunCode: GunCode,
    pending: { readonly sequence: number; readonly generation: number; readonly connectionEpoch: number },
  ): void {
    if (this.pendingAuthorizations.get(gunCode) === pending) this.pendingAuthorizations.delete(gunCode)
    if (pending.connectionEpoch !== this.connectionEpoch) return
    const retired = this.retiredAuthorizationSequences.get(gunCode) ?? new Map<number, number>()
    const now = this.now()
    for (const [sequence, expiresAt] of retired) {
      if (expiresAt <= now) retired.delete(sequence)
    }
    retired.set(pending.sequence, now + this.gun(gunCode).gunState.authTimeoutMs)
    this.retiredAuthorizationSequences.set(gunCode, retired)
  }

  private enqueueLifecycle(operation: () => Promise<void>): Promise<void> {
    const current = this.lifecycleTail.catch(() => undefined).then(operation)
    this.lifecycleTail = current.then(() => undefined, () => undefined)
    return current
  }

  private restoreBill(state: BillRetryState, generation = this.lifecycleGeneration): void {
    if (!this.started || generation !== this.lifecycleGeneration) return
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
        if (!this.started || generation !== this.lifecycleGeneration) return
        if (this.billTimers.get(state.transactionKey) !== timer) return
        this.automaticBillFlights.add(state.transactionKey)
        this.billTimers.delete(state.transactionKey)
        const flight = this.sendBill(
          this.billRetries.get(state.transactionKey) ?? state,
          generation,
        ).finally(() => this.automaticBillFlights.delete(state.transactionKey))
        this.trackRuntimeOperation(flight)
      },
      Math.max(0, state.nextRetryAt - this.now()),
    )
    this.billTimers.set(state.transactionKey, timer)
  }

  private clearRuntimeTimers(): void {
    if (this.powerLossCheckpointTimer !== undefined) this.scheduler.clear(this.powerLossCheckpointTimer)
    this.powerLossCheckpointTimer = undefined
    for (const gun of this.guns.values()) gun.stop()
    for (const timer of this.billTimers.values()) this.scheduler.clear(timer)
    this.billTimers.clear()
    this.pendingAuthorizations.clear()
    this.retiredAuthorizationSequences.clear()
    this.rejectedAuthorizationSequences.clear()
    this.remoteStartFlights.clear()
    this.remoteStopTails.clear()
  }

  private logError(error: unknown, frame?: DecodedFrame): void {
    if (!this.started) return
    this.recordEvent({
      at: this.now(), direction: 'error', type: frame?.type, sequence: frame?.sequence,
      detail: error instanceof Error ? error.message : String(error),
    })
  }

  private trackRuntimeOperation<T>(flight: Promise<T>): Promise<T> {
    this.runtimeOperationFlights.add(flight)
    void flight.finally(() => this.runtimeOperationFlights.delete(flight)).catch(() => undefined)
    return flight
  }

  private recordEvent(event: ProtocolRuntimeEvent): void {
    const owned = { ...event }
    try {
      const result = this.options.protocolEventSink?.append({ ...owned })
      if (result) void result.catch((error: unknown) => this.recordSinkFailure(error))
    } catch (error) {
      this.recordSinkFailure(error)
    }
    this.pushEvent(owned)
  }

  private recordSinkFailure(error: unknown): void {
    this.pushEvent({
      at: this.now(), direction: 'error',
      detail: `protocol-event-sink-failed: ${error instanceof Error ? error.message : String(error)}`,
    })
  }

  private notifyRealtimeReported(gunCode: GunCode): void {
    this.guns.get(gunCode)?.markRealtimeReported(this.now())
    try {
      const result = this.options.onRealtimeReported?.(this, gunCode)
      if (result) void result.catch((error: unknown) => this.logError(error))
    } catch (error) {
      this.logError(error)
    }
  }

  private notifyPlatformSettingsChanged(): void {
    try {
      const result = this.options.onPlatformSettingsChanged?.(this)
      if (result) void result.catch((error: unknown) => this.logError(error))
    } catch (error) {
      this.logError(error)
    }
  }

  private pushEvent(event: ProtocolRuntimeEvent): void {
    this.eventRing.push({ ...event })
    if (this.eventRing.length > this.protocolEventLimit) {
      this.eventRing.splice(0, this.eventRing.length - this.protocolEventLimit)
    }
  }
}

function normalizePhysicalCard(value: Buffer): Buffer {
  if (value.length === 8) return Buffer.from(value)
  if (value.length === 4) return Buffer.concat([value, Buffer.alloc(4)])
  throw new Error('物理卡号必须是 4 或 8 字节')
}

function sameBillRetryState(left: BillRetryState | undefined, right: BillRetryState): boolean {
  return left !== undefined &&
    JSON.stringify(serializeBillRetryState(left)) === JSON.stringify(serializeBillRetryState(right))
}

function isBmsTimeout(value: string): value is Extract<StartupFailure,
  | 'bms-handshake-timeout' | 'bms-identification-timeout' | 'bms-parameters-timeout'
  | 'bms-ready-timeout' | 'bms-status-timeout' | 'bms-demand-timeout' | 'bms-information-timeout'> {
  return value.startsWith('bms-') && value.endsWith('-timeout')
}

function isRemoteStartFailure(value: string): value is RemoteStartFailure {
  return ['unplugged', 'offline', 'device-fault', 'no-billing-model', 'already-charging'].includes(value)
}
