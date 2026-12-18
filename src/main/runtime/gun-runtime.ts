import { Buffer } from 'node:buffer'

import { BillingEngine, type BillingSnapshot } from '../../core/billing/engine'
import { ProtocolClock, protocolDate, validateCombinedClockOffset } from '../../core/billing/clock'
import { invalidBillingField } from '../../core/billing/fraction'
import type { BillingModel } from '../../core/billing/model'
import type { ScenarioProgressSnapshot, ScenarioRuntimeParameters, ScenarioStopCause } from './scenario-runner'
import {
  createInitialGunState,
  createPowerLossBill,
  reduceGun,
  type AuthAttempt,
  type BillRecord,
  type DcProtocolProfile,
  type GunCommand,
  type GunEffect,
  type GunFault,
  type GunState,
  type StartSource,
  type SupportedMessage,
} from '../../core/domain/gun-machine'
import {
  MessageType,
  type BmsDemand,
  type BmsInformation,
  type GunCode,
  type HardwareFaults,
  type PileCode,
  type RealtimeData,
} from '../../core/protocol/messages'

export type PeriodicMessage =
  | SupportedMessage
  | { readonly type: typeof MessageType.BMS_DEMAND; readonly body: BmsDemand }
  | { readonly type: typeof MessageType.BMS_INFORMATION; readonly body: BmsInformation }

export interface RuntimeScheduler {
  set(callback: () => void, delayMs: number): unknown
  clear(handle: unknown): void
}

export interface GunRuntimeOptions {
  readonly pileCode: PileCode
  readonly gunCode: GunCode
  readonly pileType: 'AC' | 'DC'
  readonly send: (message: PeriodicMessage) => Promise<void>
  readonly sendBatch?: (messages: readonly PeriodicMessage[]) => Promise<void>
  readonly respond?: (sequence: number, message: PeriodicMessage) => Promise<void>
  readonly billingModel?: BillingModel
  readonly dcProfile?: DcProtocolProfile
  readonly onBill?: (bill: BillRecord) => void | Promise<void>
  readonly onChargingStarted?: (gun: GunRuntime, at: number) => Promise<void>
  readonly onEvent?: (effect: Extract<GunEffect, { type: 'event' }>) => void
  readonly snapshot?: () => BillingSnapshot | undefined
  readonly now?: () => number
  readonly chargingPowerWatts?: bigint
  readonly ratedPowerWatts?: bigint
  readonly billingSpeed?: number
  readonly batteryCapacityWh?: bigint
  readonly idleRealtimeIntervalSeconds?: number
  readonly chargingRealtimeIntervalSeconds?: number
  readonly scheduler?: RuntimeScheduler
  readonly scenarioParameters?: () => ScenarioRuntimeParameters | undefined
  readonly scenarioAmountLimit4?: () => bigint | undefined
  readonly settlementTimeoutMs?: number
  readonly onStartAttemptChanged?: () => void
  readonly onAuthAttemptChanged?: (attempt: AuthAttempt | undefined) => void
}

const HARDWARE_OK: HardwareFaults = {
  emergencyStop: false,
  noRectifierModule: false,
  outletOvertemperature: false,
  acSurgeProtection: false,
  dc20Communication: false,
  fc08Communication: false,
  meterCommunication: false,
  cardReaderCommunication: false,
  rc10Communication: false,
  fanControlBoard: false,
  dcFuse: false,
  highVoltageContactor: false,
  doorOpen: false,
}

export class GunRuntime {
  private periodicTimer?: unknown
  private bmsTimer?: unknown
  private readonly domainTimers = new Map<string, unknown>()
  private readonly scheduler: RuntimeScheduler
  private running = false
  private periodicGeneration = 0
  private bmsGeneration = 0
  private cadenceCharging = false
  private billingEngine?: BillingEngine
  private billingAt?: number
  private simulatedElapsedMilliseconds = 0n
  private state: GunState
  private liveScenario?: ScenarioRuntimeParameters
  private lockedSessionScenario?: ScenarioRuntimeParameters
  private platformPowerPercent = 100
  private platformClockOffsetMs = 0
  private effectiveLocalSettings: { ratedPowerWatts: bigint; testClockOffsetMs: number }
  private requestedPowerWatts = 0n
  private effectivePowerWatts = 0n
  private settlementEffectsInFlight = 0
  private readonly idleRealtimeIntervalSeconds: number
  private readonly chargingRealtimeIntervalSeconds: number
  private lastRealtimeAt?: number
  private readonly settlementWaiters = new Map<string, {
    readonly promise: Promise<void>
    readonly resolve: () => void
    readonly reject: (error: Error) => void
    readonly timer: unknown
  }>()
  private readonly settlementTimeoutMs: number

  constructor(private readonly options: GunRuntimeOptions) {
    this.scheduler = options.scheduler ?? {
      set: (callback, delayMs) => setTimeout(callback, delayMs),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    }
    this.settlementTimeoutMs = options.settlementTimeoutMs ?? 30_000
    this.idleRealtimeIntervalSeconds = validateRealtimeInterval(options.idleRealtimeIntervalSeconds ?? 300, 'idleRealtimeIntervalSeconds', 1, 3600)
    this.chargingRealtimeIntervalSeconds = validateRealtimeInterval(options.chargingRealtimeIntervalSeconds ?? 15, 'chargingRealtimeIntervalSeconds', 1, 300)
    this.effectiveLocalSettings = { ratedPowerWatts: options.ratedPowerWatts ?? options.chargingPowerWatts ?? 10_000n, testClockOffsetMs: 0 }
    if (!Number.isSafeInteger(this.settlementTimeoutMs) || this.settlementTimeoutMs < 1)
      throw new RangeError('Settlement timeout must be a positive safe integer')
    const scenario = safeScenarioParameters(options.scenarioParameters)
    this.liveScenario = scenario ? structuredClone(scenario) : undefined
    this.state = createInitialGunState({
      pileCode: options.pileCode,
      gunCode: options.gunCode,
      pileType: options.pileType,
      connected: true,
      workAllowed: true,
      unpluggedStartPolicy: 'V16_WAIT_60_SECONDS',
      authTimeoutMs: 30_000,
      billingModel: options.billingModel,
      clockOffsetMs: 0,
      ratedPowerWatts: this.effectiveLocalSettings.ratedPowerWatts,
      meterStart4: 0n,
      initialSocPercent: scenario?.initialSoc ?? 20,
      dcProfile: options.pileType === 'DC'
        ? (scenario?.bms ? dcProfileFromScenario(scenario) : (options.dcProfile ?? defaultDcProfile()))
        : undefined,
    })
  }

  get gunState(): GunState {
    return this.state
  }

  powerLossBill(now: number): BillRecord | undefined {
    if (this.state.phase !== 'charging') return undefined
    return createPowerLossBill(this.state, this.currentBillingSnapshot(now))
  }

  get settlementWaiterCount(): number { return this.settlementWaiters.size }

  get hasActiveAttemptOrSettlementEffects(): boolean {
    return this.state.startAttempt !== undefined || this.settlementEffectsInFlight > 0
  }

  startPeriodic(): void {
    if (this.running) return
    this.running = true
    this.periodicGeneration += 1
    this.bmsGeneration += 1
    this.schedulePeriodic()
    this.scheduleBms()
  }

  stop(): void {
    this.stopPeriodic()
    for (const timer of this.domainTimers.values()) this.scheduler.clear(timer)
    this.domainTimers.clear()
    const error = new Error('Gun runtime stopped before settlement completed')
    for (const [transactionKey, waiter] of this.settlementWaiters) {
      this.scheduler.clear(waiter.timer)
      this.settlementWaiters.delete(transactionKey)
      waiter.reject(error)
    }
  }

  stopPeriodic(): void {
    this.running = false
    this.periodicGeneration += 1
    this.bmsGeneration += 1
    if (this.periodicTimer !== undefined) this.scheduler.clear(this.periodicTimer)
    this.periodicTimer = undefined
    if (this.bmsTimer !== undefined) this.scheduler.clear(this.bmsTimer)
    this.bmsTimer = undefined
  }

  setCharging(charging: boolean, transactionId?: string): void {
    this.cadenceCharging = charging
    void transactionId
    if (this.running) {
      this.schedulePeriodic()
      this.scheduleBms()
    }
  }

  setFault(fault?: GunFault): void {
    void fault
  }

  updateBillingModel(model: BillingModel): void {
    this.state = { ...this.state, billingModel: model }
  }

  async updatePlatformSettings(input: { workAllowed?: boolean; powerPercent?: number; platformClockOffsetMs?: number; billingModel?: BillingModel }, now: number): Promise<void> {
    const nextPlatformOffset = input.platformClockOffsetMs ?? this.platformClockOffsetMs
    validateCombinedClockOffset(now, nextPlatformOffset, this.effectiveLocalSettings.testClockOffsetMs)
    if (input.powerPercent !== undefined && this.state.phase === 'charging') this.currentBillingSnapshot(now)
    if (input.powerPercent !== undefined) this.platformPowerPercent = input.powerPercent
    if (input.powerPercent !== undefined) this.updatePowerSnapshot()
    if (input.platformClockOffsetMs !== undefined) this.platformClockOffsetMs = input.platformClockOffsetMs
    this.state = {
      ...this.state,
      billingModel: input.billingModel ?? this.state.billingModel,
      clockOffsetMs: this.platformClockOffsetMs + this.effectiveLocalSettings.testClockOffsetMs,
    }
    if (input.workAllowed !== undefined) {
      await this.dispatch({ type: 'setWorkAllowed', now, allowed: input.workAllowed })
    }
  }

  updateLocalSettings(input: { ratedPowerWatts?: bigint; testClockOffsetMs?: number }): void {
    const next = {
      ratedPowerWatts: input.ratedPowerWatts ?? this.effectiveLocalSettings.ratedPowerWatts,
      testClockOffsetMs: input.testClockOffsetMs ?? this.effectiveLocalSettings.testClockOffsetMs,
    }
    try {
      validateCombinedClockOffset(this.now(), this.platformClockOffsetMs, next.testClockOffsetMs)
    } catch (error) {
      if ((error as { field?: string }).field === 'combinedClockOffsetMs')
        invalidBillingField('effectiveTime', this.now() + this.platformClockOffsetMs + next.testClockOffsetMs)
      throw error
    }
    this.applyLocalSettings(next)
  }

  updateConnected(connected: boolean): void {
    this.state = { ...this.state, connected }
  }

  async dispatch(command: GunCommand, responseSequence?: number): Promise<boolean> {
    if (!this.state.startAttempt && canCreateStartAttempt(command)) this.applyNextSessionScenario()
    if (command.type === 'enterCharging' && this.lockedSessionScenario?.bms) {
      this.state = { ...this.state, dcProfile: dcProfileFromScenario(this.lockedSessionScenario) }
    }
    const previousState = this.state
    const previousPhase = this.state.phase
    const hadStartAttempt = this.state.startAttempt !== undefined
    const previousAuthGeneration = this.state.authAttempt?.generation
    const transactionKey = this.state.startAttempt?.transactionId.toString('hex')
    if (this.state.startAttempt) protocolDate(command.now, this.state.startAttempt.clockOffsetMs, 'effectiveTime')
    const transition = reduceGun(this.state, this.withFinalSnapshot(command))
    this.state = transition.state
    const startAttemptChanged = hadStartAttempt !== (this.state.startAttempt !== undefined)
    const authAttemptChanged = previousAuthGeneration !== this.state.authAttempt?.generation
    const settlementEffectsStarted = hadStartAttempt && this.state.startAttempt === undefined
    if (settlementEffectsStarted) this.settlementEffectsInFlight += 1
    if (!transactionKey && this.state.startAttempt) {
      this.lockedSessionScenario = this.liveScenario ? structuredClone(this.liveScenario) : undefined
    }
    const enteredCharging = transition.accepted && previousPhase !== 'charging' && this.state.phase === 'charging'
    if (enteredCharging) {
      try {
        this.startBilling(this.commandTime(command))
      } catch (error) {
        this.state = previousState
        throw error
      }
    }
    this.cadenceCharging = this.state.phase === 'charging'
    if (this.running) {
      this.schedulePeriodic()
      this.scheduleBms()
    }
    try {
      if (enteredCharging && this.options.onChargingStarted) {
        const chargingTransaction = this.state.startAttempt!.transactionId
        await this.options.onChargingStarted(this, this.commandTime(command))
        if (this.state.phase !== 'charging' || !this.state.startAttempt?.transactionId.equals(chargingTransaction)) {
          return transition.accepted
        }
      }
      await this.applyEffects(transition.effects, responseSequence)
      if (this.shouldSendImmediateRealtime(command, previousState, transition.effects)) {
        await this.sendRealtime()
      }
      if (transactionKey && this.state.phase === 'idle') this.settleWaiter(transactionKey)
    } catch (error) {
      if (transactionKey && this.state.phase === 'idle') this.settleWaiter(transactionKey, asError(error))
      throw error
    } finally {
      if (previousPhase === 'charging' && this.state.phase !== 'charging') {
        this.billingEngine = undefined
        this.billingAt = undefined
      }
      if (this.state.phase === 'idle') {
        this.lockedSessionScenario = undefined
      }
      if (settlementEffectsStarted) this.settlementEffectsInFlight -= 1
      if (startAttemptChanged) this.options.onStartAttemptChanged?.()
      if (authAttemptChanged) this.options.onAuthAttemptChanged?.(this.state.authAttempt)
    }
    return transition.accepted
  }

  applyScenario(parameters: ScenarioRuntimeParameters): 'APPLIED' | 'NEXT_ORDER_FIELDS_DEFERRED' {
    const next = structuredClone(parameters)
    const deferred = this.state.startAttempt !== undefined && sessionFieldsChanged(this.lockedSessionScenario, next)
    this.liveScenario = next
    if (!this.state.startAttempt) this.applyNextSessionScenario()
    if (this.running) {
      this.schedulePeriodic()
      this.scheduleBms()
    }
    return deferred ? 'NEXT_ORDER_FIELDS_DEFERRED' : 'APPLIED'
  }

  scenarioProgress(): ScenarioProgressSnapshot | undefined {
    const attempt = this.state.startAttempt
    if (!attempt) return undefined
    const snapshot = this.currentBillingSnapshot(this.now()) ?? attempt.snapshot
    return {
      phase: this.state.phase,
      transactionId: attempt.transactionId.toString('hex'),
      totalEnergyTenThousandths: snapshot.totalEnergy4,
      totalAmountTenThousandths: snapshot.totalAmount4,
      reachedAmountLimit4: this.billingEngine?.reachedAmountLimit4,
      socPercent: snapshot.socPercent,
      elapsedMilliseconds: this.simulatedElapsedMilliseconds,
      capturedAt: snapshot.endTime.getTime(),
    }
  }

  async stopAndWait(cause: ScenarioStopCause): Promise<boolean> {
    const transactionKey = this.state.startAttempt?.transactionId.toString('hex')
    if (!transactionKey || !['charging', 'settlement-pending'].includes(this.state.phase)) return false
    const waiter = this.settlementWaiter(transactionKey)
    try {
      if (this.state.phase === 'charging') {
        const accepted = await Promise.race([
          this.dispatch({ type: 'stopCharging', now: this.now(), cause }),
          waiter.promise.then(() => true),
        ])
        if (!accepted) {
          this.settleWaiter(transactionKey)
          return false
        }
      }
      await waiter.promise
      return true
    } catch (error) {
      this.settleWaiter(transactionKey, asError(error))
      throw error
    }
  }

  async sendRealtime(): Promise<void> {
    await this.options.send(this.realtimeMessage())
  }

  realtimeMessage(): Extract<PeriodicMessage, { type: typeof MessageType.REALTIME_DATA }> {
    return { type: MessageType.REALTIME_DATA, body: this.realtime() }
  }

  markRealtimeReported(at: number = this.now()): void {
    this.lastRealtimeAt = at
  }

  dcDemandMessage(): Extract<PeriodicMessage, { type: typeof MessageType.BMS_DEMAND }> {
    return { type: MessageType.BMS_DEMAND, body: this.bmsDemand() }
  }

  dcInformationMessage(): Extract<PeriodicMessage, { type: typeof MessageType.BMS_INFORMATION }> {
    return { type: MessageType.BMS_INFORMATION, body: this.bmsInformation() }
  }

  snapshot(): {
    readonly gunCode: GunCode
    readonly charging: boolean
    readonly transactionId?: string
    readonly startSource?: StartSource
    readonly orderStatus?: 'active'
    readonly fault?: GunFault
    readonly faults: readonly GunFault[]
    readonly phase: GunState['phase']
    readonly atHome: boolean
    readonly pluggedIn: boolean
    readonly workAllowed: boolean
    readonly emergencyStopped: boolean
    readonly status: RealtimeData['status']
    readonly outputVoltageTenths: number
    readonly outputCurrentTenths: number
    readonly socPercent: number
    readonly chargedEnergyTenThousandths: string
    readonly energyTenThousandths: string
    readonly lossEnergyTenThousandths: string
    readonly amountTenThousandths: string
    readonly gunTemperatureCelsius: number
    readonly batteryMaxTemperatureCelsius: number
    readonly elapsedMinutes: number
    readonly remainingMinutes: number
    readonly reportedAt?: string
    readonly requestedPowerWatts: string
    readonly effectivePowerWatts: string
  } {
    const realtime = this.realtime()
    const startAttempt = this.state.startAttempt
    return {
      gunCode: this.options.gunCode,
      charging: this.state.phase === 'charging',
      transactionId: startAttempt?.transactionId.toString('hex'),
      ...(startAttempt ? { startSource: startAttempt.source, orderStatus: 'active' as const } : {}),
      fault: this.state.fault,
      faults: this.state.fault ? [this.state.fault] : [],
      phase: this.state.phase,
      atHome: this.state.atHome,
      pluggedIn: this.state.pluggedIn,
      workAllowed: this.state.workAllowed,
      emergencyStopped: this.state.emergencyStopped,
      status: realtime.status,
      outputVoltageTenths: realtime.outputVoltageTenths,
      outputCurrentTenths: realtime.outputCurrentTenths,
      socPercent: realtime.socPercent,
      chargedEnergyTenThousandths: String(realtime.energyTenThousandths),
      energyTenThousandths: String(realtime.energyTenThousandths),
      lossEnergyTenThousandths: String(realtime.lossEnergyTenThousandths),
      amountTenThousandths: String(realtime.amountTenThousandths),
      gunTemperatureCelsius: realtime.gunTemperatureCelsius,
      batteryMaxTemperatureCelsius: realtime.batteryMaxTemperatureCelsius,
      elapsedMinutes: realtime.chargedMinutes,
      remainingMinutes: realtime.remainingMinutes,
      ...(this.lastRealtimeAt !== undefined ? { reportedAt: new Date(this.lastRealtimeAt).toISOString() } : {}),
      requestedPowerWatts: String(this.requestedPowerWatts),
      effectivePowerWatts: String(this.effectivePowerWatts),
    }
  }

  private schedulePeriodic(): void {
    if (this.periodicTimer !== undefined) this.scheduler.clear(this.periodicTimer)
    this.periodicGeneration += 1
    if (!this.running) return
    const delay = this.cadenceCharging
      ? (this.scenarioParameters()?.realtimeReportIntervalSeconds ?? this.chargingRealtimeIntervalSeconds) * 1_000
      : this.idleRealtimeIntervalSeconds * 1_000
    const generation = this.periodicGeneration
    const timer = this.scheduler.set(() => {
      if (this.periodicTimer !== timer || generation !== this.periodicGeneration) return
      this.periodicTimer = undefined
      void this.periodicTick(generation).catch((error: unknown) => {
        this.emitDiagnostic({
          type: 'event',
          event: { kind: 'periodic-send-failed', at: this.now(), detail: asError(error).message },
        })
      })
    }, delay)
    this.periodicTimer = timer
  }

  private async periodicTick(generation: number): Promise<void> {
    if (!this.running || generation !== this.periodicGeneration) return
    try {
      if (await this.stopIfBalanceExhausted()) return
      if (this.cadenceCharging && this.options.pileType === 'DC' && this.usesSharedBmsCadence() &&
        this.options.sendBatch) {
        await this.options.sendBatch([
          this.realtimeMessage(),
          { type: MessageType.BMS_DEMAND, body: this.bmsDemand() },
          { type: MessageType.BMS_INFORMATION, body: this.bmsInformation() },
        ])
        return
      }
      await this.sendRealtime()
      if (!this.running || generation !== this.periodicGeneration) return
      if (this.cadenceCharging && this.options.pileType === 'DC' && this.usesSharedBmsCadence()) {
        await this.options.send({ type: MessageType.BMS_DEMAND, body: this.bmsDemand() })
        if (!this.running || generation !== this.periodicGeneration) return
        await this.options.send({ type: MessageType.BMS_INFORMATION, body: this.bmsInformation() })
      }
    } catch (error) {
      this.emitDiagnostic({
        type: 'event',
        event: {
          kind: 'periodic-send-failed',
          at: this.now(),
          detail: error instanceof Error ? error.message : String(error),
        },
      })
    } finally {
      if (this.running && generation === this.periodicGeneration) this.schedulePeriodic()
    }
  }

  private shouldSendImmediateRealtime(
    command: GunCommand,
    previousState: GunState,
    effects: readonly GunEffect[],
  ): boolean {
    if (!this.running) return false
    if (effects.some((effect) => effect.type === 'send' && effect.message.type === MessageType.REALTIME_DATA)) return false
    if (![
      'takeGun',
      'returnGun',
      'plugIn',
      'unplug',
      'setFault',
      'clearFault',
      'emergencyStop',
      'resetEmergencyStop',
      'setWorkAllowed',
    ].includes(command.type)) return false
    return previousState.atHome !== this.state.atHome ||
      previousState.pluggedIn !== this.state.pluggedIn ||
      previousState.fault !== this.state.fault ||
      previousState.emergencyStopped !== this.state.emergencyStopped ||
      previousState.workAllowed !== this.state.workAllowed
  }

  private scheduleBms(): void {
    if (this.bmsTimer !== undefined) this.scheduler.clear(this.bmsTimer)
    this.bmsTimer = undefined
    this.bmsGeneration += 1
    if (!this.running || !this.cadenceCharging || this.options.pileType !== 'DC' || this.usesSharedBmsCadence()) return
    const generation = this.bmsGeneration
    const delay = (this.scenarioParameters()?.bmsReportIntervalSeconds ?? 15) * 1_000
    const timer = this.scheduler.set(() => {
      if (this.bmsTimer !== timer || generation !== this.bmsGeneration) return
      this.bmsTimer = undefined
      void this.bmsTick(generation)
    }, delay)
    this.bmsTimer = timer
  }

  private async bmsTick(generation: number): Promise<void> {
    try {
      await this.options.send({ type: MessageType.BMS_DEMAND, body: this.bmsDemand() })
      if (!this.running || !this.cadenceCharging || generation !== this.bmsGeneration) return
      await this.options.send({ type: MessageType.BMS_INFORMATION, body: this.bmsInformation() })
    } catch (error) {
      this.emitDiagnostic({
        type: 'event',
        event: { kind: 'periodic-send-failed', at: this.now(), detail: asError(error).message },
      })
    } finally {
      if (this.running && this.cadenceCharging && generation === this.bmsGeneration) this.scheduleBms()
    }
  }

  private async applyEffects(effects: readonly GunEffect[], responseSequence?: number): Promise<void> {
    const failures: Error[] = []
    let billPersistenceSucceeded = true
    const localEffects = effects.filter((effect) => effect.type !== 'send')
    const sendEffects = effects.filter((effect): effect is Extract<GunEffect, { type: 'send' }> => effect.type === 'send')
    for (const effect of localEffects) {
      try {
        if (effect.type === 'persistBill') await this.options.onBill?.(effect.bill)
        else if (effect.type === 'event') this.emitDiagnostic(effect)
        else if (effect.type === 'cancel') {
          const timer = this.domainTimers.get(effect.timer)
          if (timer !== undefined) this.scheduler.clear(timer)
          this.domainTimers.delete(effect.timer)
        } else {
          const existing = this.domainTimers.get(effect.timer)
          if (existing !== undefined) this.scheduler.clear(existing)
          const delay = Math.max(0, effect.dueAt - this.now())
          const timer = this.scheduler.set(() => {
            if (this.domainTimers.get(effect.timer) !== timer) return
            this.domainTimers.delete(effect.timer)
            void this.dispatch({
              type: 'timerFired',
              now: this.now(),
              timer: effect.timer,
              token: effect.token,
              dueAt: effect.dueAt,
            }).catch((error: unknown) => this.reportEffectFailure('timerFired', error))
          }, delay)
          this.domainTimers.set(effect.timer, timer)
        }
      } catch (error) {
        if (effect.type === 'persistBill') billPersistenceSucceeded = false
        const failure = asError(error)
        failures.push(failure)
        this.reportEffectFailure(effect.type, failure)
      }
    }
    for (const effect of sendEffects) {
      try {
        if (effect.message.type === MessageType.TRANSACTION_RECORD && !billPersistenceSucceeded) continue
        const passiveResponse = effect.message.type === MessageType.REMOTE_START_RESPONSE ||
          effect.message.type === MessageType.REMOTE_STOP_RESPONSE
        if (passiveResponse && responseSequence !== undefined && this.options.respond) {
          await this.options.respond(responseSequence, effect.message)
        } else {
          await this.options.send(effect.message)
        }
      } catch (error) {
        const failure = asError(error)
        failures.push(failure)
        this.reportEffectFailure(`send-0x${effect.message.type.toString(16)}`, failure)
      }
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'Multiple gun runtime effects failed')
  }

  private reportEffectFailure(effect: string, error: unknown): void {
    const failure = asError(error)
    this.emitDiagnostic({
      type: 'event',
      event: {
        kind: 'effect-application-failed',
        at: this.now(),
        detail: `${effect}: ${failure.message}`,
      },
    })
  }

  private emitDiagnostic(effect: Extract<GunEffect, { type: 'event' }>): void {
    try {
      const result = this.options.onEvent?.(effect)
      if (isThenable(result)) void Promise.resolve(result).catch(() => undefined)
    } catch {
      // Diagnostics cannot alter the state-machine result or hide its primary error.
    }
  }

  private transactionId(): Buffer {
    return this.state.startAttempt?.transactionId ?? Buffer.alloc(16)
  }

  private realtime(): RealtimeData {
    const active = this.state.phase === 'charging' || this.cadenceCharging
    const billing = active ? this.currentBillingSnapshot(this.now()) : this.state.startAttempt?.snapshot
    const chargedMinutes = billing
      ? Math.max(0, Math.floor((billing.endTime.getTime() - billing.startTime.getTime()) / 60_000))
      : 0
    const scenario = this.scenarioParameters()
    const socPercent = billing?.socPercent ?? scenario?.initialSoc ?? this.state.initialSocPercent
    const voltage = Number(scenario?.voltageTenths ?? (this.options.pileType === 'DC' ? 7_500n : 2_200n))
    const current = Number(scenario?.currentTenths ?? 160n)
    const remainingMinutes = this.remainingMinutes(socPercent, scenario)
    return {
      transactionId: this.transactionId(),
      pileCode: this.options.pileCode,
      gunCode: this.options.gunCode,
      status: active ? 3 : (this.state.fault || this.state.emergencyStopped) ? 1 : 2,
      gunAtHome: this.state.atHome ? 1 : 0,
      pluggedIn: this.state.pluggedIn ? 1 : 0,
      outputVoltageTenths: active ? voltage : 0,
      outputCurrentTenths: active ? current : 0,
      gunTemperatureCelsius: 25,
      gunCableCode: 0n,
      socPercent: this.options.pileType === 'DC' ? socPercent : 0,
      batteryMaxTemperatureCelsius: this.options.pileType === 'DC'
        ? (scenario?.batteryTemperatureCelsius ?? 30)
        : -50,
      chargedMinutes,
      remainingMinutes: this.options.pileType === 'DC' ? remainingMinutes : 0,
      energyTenThousandths: billing?.totalEnergy4 ?? 0n,
      lossEnergyTenThousandths: billing?.totalLossEnergy4 ?? 0n,
      amountTenThousandths: billing?.totalAmount4 ?? 0n,
      hardwareFaults: { ...HARDWARE_OK, emergencyStop: this.state.emergencyStopped },
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private commandTime(command: GunCommand): number {
    return command.now
  }

  private withFinalSnapshot(command: GunCommand): GunCommand {
    if (this.state.phase !== 'charging') return command
    switch (command.type) {
      case 'unplug':
      case 'setFault':
      case 'emergencyStop':
      case 'localStop':
      case 'remoteStop':
      case 'stopCharging':
        if (command.snapshot !== undefined) return command
        {
          const snapshot = this.currentBillingSnapshot(command.now)
          if (!snapshot) return { ...command, snapshot }
          const snapshotSystemTime = snapshot.endTime.getTime() -
            (this.state.startAttempt?.clockOffsetMs ?? 0)
          return {
            ...command,
            now: Math.max(command.now, snapshotSystemTime),
            snapshot,
          }
        }
      default:
        return command
    }
  }

  private startBilling(now: number): void {
    const attempt = this.state.startAttempt
    if (!attempt) return
    protocolDate(now, attempt.clockOffsetMs, 'effectiveTime')
    const clock = new ProtocolClock(() => now)
    clock.enableTestOffset(attempt.clockOffsetMs)
    const batteryCapacityDeciWh = this.lockedSessionScenario?.batteryCapacityDeciWh ??
      this.scenarioParameters()?.batteryCapacityDeciWh
    this.billingEngine = new BillingEngine({
      attempt: clock.createStartAttempt(attempt.model),
      startSystemTimeMs: now,
      meterStart4: attempt.snapshot.meterStart4,
      ...(batteryCapacityDeciWh !== undefined
        ? { batteryCapacityDeciWh }
        : { batteryCapacityWh: this.options.batteryCapacityWh ?? 100_000n }
      ),
      initialSocPercent: this.state.initialSocPercent,
    })
    this.billingAt = now
    this.simulatedElapsedMilliseconds = 0n
    this.updatePowerSnapshot()
    this.advanceBilling(now)
  }

  private currentBillingSnapshot(now: number): BillingSnapshot | undefined {
    let supplied: BillingSnapshot | undefined
    try {
      supplied = this.options.snapshot?.()
    } catch (error) {
      this.emitDiagnostic({
        type: 'event',
        event: { kind: 'snapshot-failed', at: now, detail: asError(error).message },
      })
      return undefined
    }
    if (supplied !== undefined) {
      this.updatePowerSnapshot()
      return supplied
    }
    this.advanceBilling(now)
    return this.billingEngine?.snapshot()
  }

  private async stopIfBalanceExhausted(): Promise<boolean> {
    if (this.state.phase !== 'charging') return false
    const balance = this.state.startAttempt?.balance
    if (balance === undefined) return false
    const now = this.now()
    const snapshot = this.currentBillingSnapshot(now)
    if (!snapshot) return false
    const balanceTenThousandths = balance * 100n
    if (snapshot.totalAmount4 < balanceTenThousandths &&
      this.billingEngine?.reachedAmountLimit4 !== balanceTenThousandths) return false
    await this.dispatch({ type: 'stopCharging', now, cause: 'amount-target', snapshot })
    return true
  }

  private advanceBilling(now: number): void {
    if (!this.billingEngine || this.billingAt === undefined) return
    const at = Math.max(now, this.billingAt)
    if (at === this.billingAt) return
    const speed = this.scenarioParameters()?.speed ?? this.options.billingSpeed ?? 1
    const balance4 = this.state.startAttempt ? this.state.startAttempt.balance * 100n : undefined
    const target4 = this.options.scenarioAmountLimit4?.()
    const amountLimit4 = target4 !== undefined && (balance4 === undefined || target4 < balance4) ? target4 : balance4
    this.updatePowerSnapshot()
    this.billingEngine.advance({
      systemTimeMs: at,
      powerWatts: this.effectivePowerWatts,
      speed,
      amountLimit4,
    })
    this.simulatedElapsedMilliseconds += BigInt(at - this.billingAt) * BigInt(speed)
    this.billingAt = at
  }

  private bmsDemand(): BmsDemand {
    const scenario = this.scenarioParameters()
    const voltage = Number(scenario?.voltageTenths ?? 7_500n)
    const current = Number(scenario?.currentTenths ?? 160n)
    const billing = this.currentBillingSnapshot(this.now())
    const soc = billing?.socPercent ?? scenario?.initialSoc ?? this.state.initialSocPercent
    const chargedMinutes = billing
      ? Math.max(0, Math.floor((billing.endTime.getTime() - billing.startTime.getTime()) / 60_000))
      : 0
    return {
      transactionId: this.transactionId(), pileCode: this.options.pileCode, gunCode: this.options.gunCode,
      requestedVoltageTenths: Number(scenario?.bms?.demand.requestedVoltageTenths ?? voltage),
      requestedCurrentTenths: Number(scenario?.bms?.demand.requestedCurrentTenths ?? current),
      chargingMode: scenario?.bms?.demand.chargingMode ?? 1,
      measuredVoltageTenths: voltage, measuredCurrentTenths: current,
      maxCellVoltageHundredths: 420, maxCellVoltageGroup: 1, socPercent: soc,
      remainingMinutes: this.remainingMinutes(soc, scenario), chargerOutputVoltageTenths: voltage,
      chargerOutputCurrentTenths: current, chargedMinutes,
    }
  }

  private bmsInformation(): BmsInformation {
    const temperature = this.scenarioParameters()?.batteryTemperatureCelsius ?? 30
    return {
      transactionId: this.transactionId(), pileCode: this.options.pileCode, gunCode: this.options.gunCode,
      maxCellVoltageNumber: 1, maxBatteryTemperatureCelsius: temperature, maxTemperaturePoint: 1,
      minBatteryTemperatureCelsius: temperature, minTemperaturePoint: 1, cellVoltageStatus: 0,
      socStatus: 0, chargingOvercurrentStatus: 0, batteryOvertemperatureStatus: 0,
      insulationStatus: 0, outputConnectorStatus: 0, chargingPermission: 0,
    }
  }

  private scenarioParameters(): ScenarioRuntimeParameters | undefined {
    if (this.liveScenario) return structuredClone(this.liveScenario)
    try { return this.options.scenarioParameters?.() } catch { return undefined }
  }

  private applyLocalSettings(next: { ratedPowerWatts: bigint; testClockOffsetMs: number }): void {
    this.effectiveLocalSettings = { ...next }
    this.state = { ...this.state, ratedPowerWatts: next.ratedPowerWatts, clockOffsetMs: this.platformClockOffsetMs + next.testClockOffsetMs }
    this.updatePowerSnapshot()
  }

  private remainingMinutes(soc: number, scenario?: ScenarioRuntimeParameters): number {
    const powerWatts = this.effectivePowerWatts > 0n ? this.effectivePowerWatts : scenario?.powerWatts ?? 0n
    if (!scenario || powerWatts <= 0n) return 0
    const target = Math.max(soc, scenario.targetSoc)
    const capacityDeciWh = this.lockedSessionScenario?.batteryCapacityDeciWh ?? scenario.batteryCapacityDeciWh
    const remainingDeciWh = capacityDeciWh * BigInt(Math.max(0, target - soc)) / 100n
    return Number((remainingDeciWh * 6n + powerWatts - 1n) / powerWatts)
  }

  private updatePowerSnapshot(): void {
    const scenarioPower = this.scenarioParameters()?.powerWatts
    this.requestedPowerWatts = scenarioPower ?? this.options.chargingPowerWatts ?? 10_000n
    const cap = (this.state.startAttempt?.ratedPowerWatts ?? this.effectiveLocalSettings.ratedPowerWatts) * BigInt(this.platformPowerPercent) / 100n
    this.effectivePowerWatts = this.requestedPowerWatts < cap ? this.requestedPowerWatts : cap
  }

  private settlementWaiter(transactionKey: string) {
    const existing = this.settlementWaiters.get(transactionKey)
    if (existing) return existing
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((onResolve, onReject) => { resolve = onResolve; reject = onReject })
    const timer = this.scheduler.set(() => {
      const current = this.settlementWaiters.get(transactionKey)
      if (!current || current.timer !== timer) return
      this.settlementWaiters.delete(transactionKey)
      current.reject(new Error(`Settlement timed out after ${this.settlementTimeoutMs}ms`))
    }, this.settlementTimeoutMs)
    const waiter = { promise, resolve, reject, timer }
    this.settlementWaiters.set(transactionKey, waiter)
    return waiter
  }

  private settleWaiter(transactionKey: string, error?: Error): void {
    const waiter = this.settlementWaiters.get(transactionKey)
    if (!waiter) return
    this.settlementWaiters.delete(transactionKey)
    this.scheduler.clear(waiter.timer)
    if (error) waiter.reject(error)
    else waiter.resolve()
  }

  private usesSharedBmsCadence(): boolean {
    const scenario = this.scenarioParameters()
    return (scenario?.bmsReportIntervalSeconds ?? 15) ===
      (scenario?.realtimeReportIntervalSeconds ?? 15)
  }

  private applyNextSessionScenario(): void {
    const scenario = this.liveScenario
    if (!scenario) return
    this.state = {
      ...this.state,
      initialSocPercent: scenario.initialSoc,
      dcProfile: this.options.pileType === 'DC' && scenario.bms
        ? dcProfileFromScenario(scenario)
        : this.state.dcProfile,
    }
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

function safeScenarioParameters(
  read?: () => ScenarioRuntimeParameters | undefined,
): ScenarioRuntimeParameters | undefined {
  try { return read?.() } catch { return undefined }
}

function validateRealtimeInterval(value: number, field: string, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${field} must be an integer between ${min} and ${max}`)
  }
  return value
}

function defaultDcProfile(): DcProtocolProfile {
  return {
    handshake: {
      bmsProtocolVersion: Buffer.from([1, 0, 0]), batteryType: 1,
      ratedCapacityTenthsAh: 1_000, ratedTotalVoltageTenths: 7_500,
      manufacturer: 'SIM1', batteryPackSerial: Buffer.alloc(4), manufactureYear: 2026,
      manufactureMonth: 1, manufactureDay: 1, chargeCount: 1n, property: 0,
      vin: 'SIMULATOR00000001', softwareVersion: Buffer.alloc(8),
    },
    parameters: {
      maxCellVoltageHundredths: 420, maxChargeCurrentTenths: 160,
      nominalEnergyTenths: 600, maxTotalVoltageTenths: 7_500,
      maxTemperatureCelsius: 60, socTenthsPercent: 200,
      currentBatteryVoltageRaw: 7_000, chargerMaxOutputVoltageTenths: 8_000,
      chargerMinOutputVoltageTenths: 2_000, chargerMaxOutputCurrentTenths: 250,
      chargerMinOutputCurrentTenths: 0,
    },
    chargingEnd: {
      minCellVoltageHundredths: 300, maxCellVoltageHundredths: 420,
      minBatteryTemperatureCelsius: 25, maxBatteryTemperatureCelsius: 30,
      chargerNumber: 1n,
    },
  }
}

function dcProfileFromScenario(scenario: ScenarioRuntimeParameters): DcProtocolProfile {
  const bms = scenario.bms
  if (!bms) return defaultDcProfile()
  const defaults = defaultDcProfile()
  return {
    handshake: {
      bmsProtocolVersion: Buffer.from(bms.handshake.bmsProtocolVersion, 'hex'),
      batteryType: bms.handshake.batteryType,
      ratedCapacityTenthsAh: Number(bms.handshake.ratedCapacityTenthsAh),
      ratedTotalVoltageTenths: Number(bms.handshake.ratedTotalVoltageTenths),
      manufacturer: bms.handshake.manufacturer,
      batteryPackSerial: Buffer.from(bms.handshake.batteryPackSerial, 'hex'),
      manufactureYear: bms.handshake.manufactureYear,
      manufactureMonth: bms.handshake.manufactureMonth,
      manufactureDay: bms.handshake.manufactureDay,
      chargeCount: BigInt(bms.handshake.chargeCount),
      property: bms.handshake.property,
      vin: bms.handshake.vin,
      softwareVersion: Buffer.from(bms.handshake.softwareVersion, 'hex'),
    },
    parameters: {
      ...defaults.parameters,
      maxCellVoltageHundredths: Number(bms.parameters.maxCellVoltageHundredths),
      maxChargeCurrentTenths: Number(bms.parameters.maxChargeCurrentTenths),
      nominalEnergyTenths: Number(bms.parameters.nominalEnergyTenths),
      maxTotalVoltageTenths: Number(bms.parameters.maxTotalVoltageTenths),
      maxTemperatureCelsius: bms.parameters.maxTemperatureCelsius,
      socTenthsPercent: Number(bms.parameters.socTenthsPercent),
      currentBatteryVoltageRaw: Number(bms.parameters.currentBatteryVoltageRaw),
    },
    chargingEnd: defaults.chargingEnd,
  }
}

function canCreateStartAttempt(command: GunCommand): boolean {
  return command.type === 'remoteStart' || command.type === 'authorizationResponse'
}

function sessionFieldsChanged(
  locked: ScenarioRuntimeParameters | undefined,
  next: ScenarioRuntimeParameters,
): boolean {
  if (!locked) return false
  return locked.initialSoc !== next.initialSoc || locked.batteryCapacityDeciWh !== next.batteryCapacityDeciWh ||
    JSON.stringify(locked.bms?.handshake) !== JSON.stringify(next.bms?.handshake) ||
    JSON.stringify(locked.bms?.parameters) !== JSON.stringify(next.bms?.parameters)
}
