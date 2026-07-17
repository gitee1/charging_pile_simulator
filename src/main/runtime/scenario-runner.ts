import { Buffer } from 'node:buffer'

import { scenarioSchema, type Scenario } from '../../core/domain/models'
import type { BillRecord, GunFault } from '../../core/domain/gun-machine'
import type { StartupFailure } from '../../core/domain/start-policy'
import type { ScenarioTemplateStore as PersistedScenarioTemplateStore } from '../persistence/scenario-template-store'

export type PileType = 'AC' | 'DC'
export interface ScenarioTarget { readonly pileId: string; readonly gunId: string; readonly pileType: PileType }
export type ScenarioScope =
  | { readonly kind: 'CURRENT_GUN'; readonly target: ScenarioTarget }
  | { readonly kind: 'ALL_SAME_TYPE'; readonly target: ScenarioTarget }
export interface RunningParameters {
  readonly powerKw: number
  readonly batteryCapacityKwh: number
  readonly initialSoc: number
  readonly pricePerKwh: number
}
export interface ScenarioRuntimeParameters {
  readonly powerMode: 'POWER' | 'VOLTAGE_CURRENT'
  readonly powerWatts: bigint
  readonly voltageTenths: bigint
  readonly currentTenths: bigint
  readonly batteryCapacityWh: bigint
  readonly batteryTemperatureCelsius: number
  readonly realtimeReportIntervalSeconds: number
  readonly bmsReportIntervalSeconds?: number
  readonly bms: Scenario['bms']
  readonly initialSoc: number
  readonly targetSoc: number
  readonly speed: number
}
export type ScenarioFault =
  | {
      readonly type: 'START_FAILURE'
      readonly timing: 'IMMEDIATE' | 'NEXT_STAGE'
      readonly reason?: StartupFailure | 'number-mismatch'
    }
  | { readonly type: 'CHARGING_ABORT'; readonly reason: GunFault | StartupFailure }
  | { readonly type: 'EMERGENCY_STOP' }
  | { readonly type: 'BMS_TIMEOUT'; readonly durationMs: number }
  | { readonly type: 'CRC_CORRUPTION' }
  | { readonly type: 'SPLIT_WRITE'; readonly parts: number }
  | { readonly type: 'MERGE_FRAME' }
  | { readonly type: 'OMIT_HEARTBEAT' }
  | { readonly type: 'PLATFORM_RESPONSE_DELAY'; readonly delayMs: number }
  | { readonly type: 'BILL_DELAY'; readonly delayMs: number }
  | { readonly type: 'DUPLICATE_BILL' }
  | { readonly type: 'WRONG_TRANSACTION_ID'; readonly value: string }
  | { readonly type: 'WRONG_STOP_REASON'; readonly value: number }
  | {
      readonly type: 'ILLEGAL_PERIOD_TOTALS'
      readonly energyKwh: number
      readonly amount: number
      readonly buckets?: Partial<Record<'sharp' | 'peak' | 'flat' | 'valley', {
        readonly energyTenThousandths: string
        readonly amountTenThousandths: string
      }>>
    }

type EndCondition = { readonly kind: 'SOC' | 'ENERGY' | 'AMOUNT' | 'DURATION'; readonly target: number; readonly autoStop: boolean }
interface TargetState {
  stageIndex: number
  parameters: RunningParameters
  energyWattMilliseconds: bigint
  amountNumerator: bigint
  elapsedMilliseconds: bigint
  stopped: boolean
  faults: ScenarioFault[]
  pendingStartFailure: boolean
  failureReason?: 'START_FAILURE'
  bmsTimeoutUntil?: number
  billDelayMs?: number
  duplicateBill?: boolean
  transactionIdOverride?: string
  stopReasonOverride?: number
  illegalPeriodTotals?: Extract<ScenarioFault, { type: 'ILLEGAL_PERIOD_TOTALS' }>
  mode: 'AUTO' | 'MANUAL'
  speed: number
  endCondition?: EndCondition
  runtimeParameters?: ScenarioRuntimeParameters
  stopEffectStarted?: boolean
}
interface Template { readonly mode: 'AUTO' | 'MANUAL'; readonly speed: number; readonly parameters: RunningParameters; readonly endCondition?: EndCondition }
export interface ScenarioTemplateStore {
  save(id: string, template: Template): Promise<void>
  load(id: string): Promise<Template | null>
  delete(id: string): Promise<void>
}

export class InMemoryScenarioTemplateStore implements ScenarioTemplateStore {
  private readonly templates = new Map<string, Template>()
  async save(id: string, template: Template): Promise<void> { this.templates.set(id, structuredClone(template)) }
  async load(id: string): Promise<Template | null> { return structuredClone(this.templates.get(id) ?? null) }
  async delete(id: string): Promise<void> { this.templates.delete(id) }
}

export interface ScenarioRunnerOptions {
  readonly targets: readonly ScenarioTarget[]
  readonly mode: 'AUTO' | 'MANUAL'
  readonly speed: number
  readonly parameters?: Partial<RunningParameters>
  readonly endCondition?: EndCondition
  readonly templateStore?: ScenarioTemplateStore
  readonly eventLog?: { appendBusinessEvent(event: Record<string, unknown>): Promise<void> | void }
  readonly now?: () => number
  readonly runtimePort?: ScenarioRuntimePort
  readonly scheduler?: ScenarioScheduler
}
export type FaultApplicationResult = 'APPLIED' | 'QUEUED' | 'REJECTED'
export interface ScenarioRuntimePort {
  applyFault(target: ScenarioTarget, fault: ScenarioFault): Promise<Exclude<FaultApplicationResult, 'QUEUED'>>
  stopTarget?(target: ScenarioTarget, cause: ScenarioStopCause): Promise<boolean>
}
export type ScenarioStopCause = 'soc-target' | 'energy-target' | 'amount-target' | 'time-target'
export interface ScenarioScheduler {
  set(callback: () => void, delayMs: number): unknown
  clear(handle: unknown): void
}

const DEFAULT_PARAMETERS: RunningParameters = {
  powerKw: 7, batteryCapacityKwh: 60, initialSoc: 20, pricePerKwh: 1,
}
const STAGES = {
  AC: ['AC_PREPARE', 'AC_CHARGING', 'AC_STOPPING', 'COMPLETE'],
  DC: ['DC_HANDSHAKE', 'DC_PARAMETERS', 'DC_CHARGING', 'DC_STOPPING', 'COMPLETE'],
} as const
const SPEEDS = new Set([1, 10, 60, 3600])

function targetKey(target: ScenarioTarget): string { return `${target.pileId}\u0000${target.gunId}` }
function validateParameters(value: RunningParameters): RunningParameters {
  if (![value.powerKw, value.batteryCapacityKwh, value.pricePerKwh].every((item) => Number.isFinite(item) && item >= 0))
    throw new TypeError('Scenario parameters must be finite and non-negative')
  if (value.batteryCapacityKwh <= 0 || value.initialSoc < 0 || value.initialSoc > 100)
    throw new TypeError('Battery capacity and initial SOC are invalid')
  return { ...value }
}

export class ScenarioRunner {
  private mode: 'AUTO' | 'MANUAL'
  private speed: number
  private endCondition?: EndCondition
  private paused = false
  private pending: RunningParameters
  private readonly scopedPending = new Map<string, RunningParameters>()
  private readonly states = new Map<string, TargetState>()
  private readonly scenarios = new Map<string, Scenario>()
  private readonly eventFlights = new Set<Promise<void>>()
  private readonly pendingFaults = new Map<string, ScenarioFault[]>()
  private readonly targets: readonly ScenarioTarget[]
  private readonly templateStore: ScenarioTemplateStore
  private readonly scheduler: ScenarioScheduler
  private timer?: unknown
  private closed = false

  constructor(private readonly options: ScenarioRunnerOptions) {
    if (!SPEEDS.has(options.speed) || !Number.isInteger(options.speed)) throw new RangeError('Unsupported scenario speed')
    this.speed = options.speed
    this.mode = options.mode
    this.endCondition = options.endCondition
    this.targets = options.targets.map((target) => ({ ...target }))
    this.pending = validateParameters({ ...DEFAULT_PARAMETERS, ...options.parameters })
    this.templateStore = options.templateStore ?? new InMemoryScenarioTemplateStore()
    this.scheduler = options.scheduler ?? {
      set: (callback, delayMs) => setTimeout(callback, delayMs),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    }
  }

  get pendingParameters(): Readonly<RunningParameters> { return { ...this.pending } }

  resolveScope(scope: ScenarioScope): ScenarioTarget[] {
    if (scope.kind === 'CURRENT_GUN') return [{ ...scope.target }]
    return this.targets.filter((target) => target.pileType === scope.target.pileType).map((target) => ({ ...target }))
  }

  async start(scope: ScenarioScope): Promise<void> {
    if (this.closed) throw new Error('Scenario runner is closed')
    const targets = this.resolveScope(scope)
    for (const target of targets) {
      const parameters = this.scopedPending.get(targetKey(target)) ?? this.pending
      const scenario = this.scenarios.get(targetKey(target))
      this.states.set(targetKey(target), {
        stageIndex: 0, parameters: { ...parameters }, energyWattMilliseconds: 0n,
        amountNumerator: 0n, elapsedMilliseconds: 0n, stopped: false, faults: [],
        pendingStartFailure: false, mode: this.scenarios.get(targetKey(target))?.mode ?? this.mode,
        speed: this.scenarios.get(targetKey(target))?.speed ?? this.speed,
        endCondition: scenarioEndCondition(this.scenarios.get(targetKey(target))) ?? this.endCondition,
        runtimeParameters: scenario ? runtimeParametersFromScenario(scenario) : undefined,
      })
    }
    for (const target of targets) {
      const key = targetKey(target)
      const faults = this.pendingFaults.get(key) ?? []
      this.pendingFaults.delete(key)
      for (const fault of faults) await this.applyFault(target, fault)
    }
    this.scheduleTick()
  }

  pause(): void {
    this.paused = true
    this.clearTimer()
  }
  resume(): void {
    if (this.closed) return
    this.paused = false
    this.scheduleTick()
  }

  async close(): Promise<void> {
    this.closed = true
    this.clearTimer()
    await Promise.allSettled([...this.eventFlights])
  }

  nextStage(target: ScenarioTarget): void {
    const state = this.requireState(target)
    const stages = STAGES[target.pileType]
    state.stageIndex = Math.min(state.stageIndex + 1, stages.length - 1)
    this.applyDeferredStartFailure(state)
    if (state.stageIndex === stages.length - 1) state.stopped = true
  }

  advanceInterval(realMilliseconds: number): void {
    if (this.paused) return
    if (!Number.isSafeInteger(realMilliseconds) || realMilliseconds < 0)
      throw new RangeError('Interval must be a non-negative safe integer')
    for (const target of this.targets) {
      const state = this.states.get(targetKey(target))
      if (!state || state.stopped) continue
      state.parameters = { ...(this.scopedPending.get(targetKey(target)) ?? this.pending) }
      if (state.runtimeParameters) {
        state.runtimeParameters = {
          ...state.runtimeParameters,
          powerWatts: decimalToScaled(state.parameters.powerKw, 3),
          batteryCapacityWh: decimalToScaled(state.parameters.batteryCapacityKwh, 3),
          initialSoc: state.parameters.initialSoc,
        }
      }
      const stages = STAGES[target.pileType]
      const chargingStage = target.pileType === 'AC' ? 'AC_CHARGING' : 'DC_CHARGING'
      const charging = stages[state.stageIndex] === chargingStage
      if (charging) {
        const simulatedMilliseconds = BigInt(realMilliseconds) * BigInt(state.speed)
        const deltaWattMilliseconds = decimalToScaled(state.parameters.powerKw, 3) * simulatedMilliseconds
        state.elapsedMilliseconds += simulatedMilliseconds
        state.energyWattMilliseconds += deltaWattMilliseconds
        state.amountNumerator += deltaWattMilliseconds * decimalToScaled(state.parameters.pricePerKwh, 4)
        if (this.reachedTarget(state) && state.endCondition?.autoStop) {
          state.stageIndex = stages.length - 2
          this.stopRuntimeTarget(target, state)
        }
      }
      if (state.mode === 'AUTO' && !state.stopped && !charging) {
        state.stageIndex = Math.min(state.stageIndex + 1, stages.length - 1)
        this.applyDeferredStartFailure(state)
        if (state.stageIndex === stages.length - 1) state.stopped = true
      }
    }
  }

  updateParameters(parameters: Partial<RunningParameters>, scope?: ScenarioScope): void {
    if (!scope) {
      this.pending = validateParameters({ ...this.pending, ...parameters })
      for (const target of this.targets) this.recordParameterChange(target, 'ALL_TARGETS')
      return
    }
    for (const target of this.resolveScope(scope)) {
      const key = targetKey(target)
      const base = this.scopedPending.get(key) ?? this.states.get(key)?.parameters ?? this.pending
      this.scopedPending.set(key, validateParameters({ ...base, ...parameters }))
      this.recordParameterChange(target, scope.kind)
    }
  }

  snapshot(target: ScenarioTarget) {
    const state = this.requireState(target)
    const energy4 = state.energyWattMilliseconds / 360_000n
    const amount4 = state.amountNumerator / 3_600_000_000n
    const elapsedSeconds = Number(state.elapsedMilliseconds / 1_000n)
    const soc = this.soc(state)
    return {
      stage: STAGES[target.pileType][state.stageIndex], parameters: { ...state.parameters },
      energyKwh: Number(energy4) / 10_000, amount: Number(amount4) / 10_000, elapsedSeconds,
      energyTenThousandths: energy4, amountTenThousandths: amount4,
      elapsedMilliseconds: state.elapsedMilliseconds, soc, stopped: state.stopped, faults: [...state.faults],
      failureReason: state.failureReason,
    }
  }

  applyScenario(input: Scenario, scope: ScenarioScope): void {
    const scenario = scenarioSchema.parse(input)
    if (!SPEEDS.has(scenario.speed)) throw new RangeError('Unsupported scenario speed')
    for (const target of this.resolveScope(scope)) {
      if (scenario.pileType !== 'BOTH' && scenario.pileType !== target.pileType)
        throw new TypeError('Scenario pile type does not match target')
      this.scenarios.set(targetKey(target), structuredClone(scenario))
      const parameters = parametersFromScenario(scenario)
      this.scopedPending.set(targetKey(target), parameters)
      const state = this.states.get(targetKey(target))
      if (state) {
        state.mode = scenario.mode
        state.speed = scenario.speed
        state.endCondition = scenarioEndCondition(scenario)
        state.runtimeParameters = runtimeParametersFromScenario(scenario)
      }
    }
  }

  async loadScenarioTemplate(
    store: PersistedScenarioTemplateStore,
    id: string,
    scope: ScenarioScope,
  ): Promise<Scenario> {
    const scenario = await store.load(id)
    if (!scenario) throw new Error(`Scenario template not found: ${id}`)
    this.applyScenario(scenario, scope)
    return structuredClone(scenario)
  }

  scenarioFor(target: ScenarioTarget): Scenario | undefined {
    const scenario = this.scenarios.get(targetKey(target))
    return scenario ? structuredClone(scenario) : undefined
  }

  runtimeParameters(target: ScenarioTarget): ScenarioRuntimeParameters {
    const live = this.states.get(targetKey(target))?.runtimeParameters
    if (live) return structuredClone(live)
    const scenario = this.scenarios.get(targetKey(target))
    if (!scenario) throw new Error('No persisted scenario is applied to target')
    return runtimeParametersFromScenario(scenario)
  }

  async flushEvents(): Promise<void> { await Promise.all([...this.eventFlights]) }

  async saveTemplate(id: string): Promise<void> {
    await this.templateStore.save(id, { mode: this.mode, speed: this.speed, parameters: { ...this.pending }, ...(this.endCondition ? { endCondition: { ...this.endCondition } } : {}) })
  }
  async loadTemplate(id: string): Promise<void> {
    const template = await this.templateStore.load(id)
    if (!template) throw new Error(`Scenario template not found: ${id}`)
    this.mode = template.mode
    this.speed = template.speed
    this.pending = validateParameters(template.parameters)
    this.endCondition = template.endCondition
  }
  async deleteTemplate(id: string): Promise<void> { await this.templateStore.delete(id) }

  async injectFault(scope: ScenarioScope, fault: ScenarioFault): Promise<void> {
    for (const target of this.resolveScope(scope)) {
      const state = this.states.get(targetKey(target))
      if (!state) {
        const queue = this.pendingFaults.get(targetKey(target)) ?? []
        queue.push(structuredClone(fault))
        this.pendingFaults.set(targetKey(target), queue)
        await this.logFault(target, fault, 'QUEUED')
      } else await this.applyFault(target, fault)
    }
  }

  shouldOmitBms(target: ScenarioTarget, at = this.options.now?.() ?? Date.now()): boolean {
    return at < (this.requireState(target).bmsTimeoutUntil ?? Number.NEGATIVE_INFINITY)
  }

  takeTransportFault(target: ScenarioTarget, context: TransportWriteContext): TransportFault | undefined {
    const state = this.states.get(targetKey(target))
    if (!state) return undefined
    const index = state.faults.findIndex((fault) => isTransportFault(fault) && transportFaultMatches(fault, context))
    if (index < 0) return undefined
    return state.faults.splice(index, 1)[0] as TransportFault
  }

  async prepareBills<T extends Record<string, unknown>>(target: ScenarioTarget, bill: T): Promise<T[]> {
    const state = this.requireState(target)
    if ((state.billDelayMs ?? 0) > 0) await new Promise((resolve) => setTimeout(resolve, state.billDelayMs))
    const transformed = {
      ...structuredClone(bill),
      ...(state.transactionIdOverride ? { transactionId: state.transactionIdOverride } : {}),
      ...(state.stopReasonOverride !== undefined ? { stopReason: state.stopReasonOverride } : {}),
      ...(state.illegalPeriodTotals ? {
        periodEnergyKwh: state.illegalPeriodTotals.energyKwh,
        periodAmount: state.illegalPeriodTotals.amount,
      } : {}),
    } as T
    return state.duplicateBill ? [transformed, structuredClone(transformed)] : [transformed]
  }

  async prepareBillRecords(target: ScenarioTarget, bill: BillRecord): Promise<BillRecord[]> {
    const state = this.requireState(target)
    if ((state.billDelayMs ?? 0) > 0) await new Promise((resolve) => setTimeout(resolve, state.billDelayMs))
    const original = cloneBillRecord(bill)
    let transactionId = Buffer.from(original.record.transactionId)
    if (state.transactionIdOverride) {
      const sourceDigits = [...state.transactionIdOverride]
        .map((character) => /\d/.test(character) ? character : String(character.charCodeAt(0) % 10))
        .join('') || '0'
      const digits = sourceDigits.repeat(Math.ceil(32 / sourceDigits.length)).slice(0, 32)
      const replacement = Buffer.from(digits, 'hex')
      if (replacement.equals(transactionId)) replacement[15] ^= 0xff
      transactionId = replacement
    }
    const buckets = Object.fromEntries((['sharp', 'peak', 'flat', 'valley'] as const).map((name) => {
      const override = state.illegalPeriodTotals?.buckets?.[name]
      return [name, {
        ...original.record[name],
        ...(override ? {
          energyTenThousandths: BigInt(override.energyTenThousandths),
          amountTenThousandths: BigInt(override.amountTenThousandths),
        } : {}),
      }]
    })) as Pick<BillRecord['record'], 'sharp' | 'peak' | 'flat' | 'valley'>
    let record: BillRecord['record'] = {
      ...original.record,
      ...buckets,
      transactionId,
      ...(state.stopReasonOverride !== undefined
        ? { stopReason: state.stopReasonOverride as BillRecord['record']['stopReason'] }
        : {}),
    }
    if (state.illegalPeriodTotals) {
      record = {
        ...record,
        totalEnergyTenThousandths: state.illegalPeriodTotals.buckets
          ? sumBuckets(record, 'energyTenThousandths')
          : decimalToScaled(state.illegalPeriodTotals.energyKwh, 4),
        totalAmountTenThousandths: state.illegalPeriodTotals.buckets
          ? sumBuckets(record, 'amountTenThousandths')
          : decimalToScaled(state.illegalPeriodTotals.amount, 4),
      }
    }
    const transformed: BillRecord = { ...original, record }
    const duplicate = state.duplicateBill === true
    state.billDelayMs = undefined
    state.duplicateBill = undefined
    state.transactionIdOverride = undefined
    state.stopReasonOverride = undefined
    state.illegalPeriodTotals = undefined
    return duplicate ? [transformed, cloneBillRecord(transformed)] : [transformed]
  }

  private requireState(target: ScenarioTarget): TargetState {
    const state = this.states.get(targetKey(target))
    if (!state) throw new Error(`Scenario target is not running: ${target.pileId}/${target.gunId}`)
    return state
  }
  private reachedTarget(state: TargetState): boolean {
    const condition = state.endCondition
    if (!condition) return false
    switch (condition.kind) {
      case 'SOC': return this.soc(state) >= condition.target
      case 'ENERGY': return state.energyWattMilliseconds >= decimalToScaled(condition.target, 4) * 360_000n
      case 'AMOUNT': return state.amountNumerator >= decimalToScaled(condition.target, 4) * 3_600_000_000n
      case 'DURATION': return state.elapsedMilliseconds >= decimalToScaled(condition.target, 0) * 1_000n
    }
  }
  private applyDeferredStartFailure(state: TargetState): void {
    if (!state.pendingStartFailure) return
    state.pendingStartFailure = false
    this.failStart(state)
  }
  private failStart(state: TargetState): void {
    state.stopped = true
    state.failureReason = 'START_FAILURE'
  }
  private async applyFault(target: ScenarioTarget, fault: ScenarioFault): Promise<void> {
    const state = this.requireState(target)
    const result = await this.options.runtimePort?.applyFault(target, structuredClone(fault)) ?? 'APPLIED'
    if (result === 'APPLIED') {
      state.faults.push(structuredClone(fault))
      if (fault.type === 'START_FAILURE') {
        if (fault.timing === 'IMMEDIATE') this.failStart(state)
        else state.pendingStartFailure = true
      }
      if (fault.type === 'EMERGENCY_STOP') state.stopped = true
      if (fault.type === 'BMS_TIMEOUT') state.bmsTimeoutUntil = (this.options.now?.() ?? Date.now()) + fault.durationMs
      if (fault.type === 'BILL_DELAY') state.billDelayMs = fault.delayMs
      if (fault.type === 'DUPLICATE_BILL') state.duplicateBill = true
      if (fault.type === 'WRONG_TRANSACTION_ID') state.transactionIdOverride = fault.value
      if (fault.type === 'WRONG_STOP_REASON') state.stopReasonOverride = fault.value
      if (fault.type === 'ILLEGAL_PERIOD_TOTALS') state.illegalPeriodTotals = structuredClone(fault)
    }
    await this.logFault(target, fault, result)
  }
  private async logFault(target: ScenarioTarget, fault: ScenarioFault, result: FaultApplicationResult): Promise<void> {
    await this.options.eventLog?.appendBusinessEvent({
      timestamp: this.options.now?.() ?? Date.now(), kind: 'fault-injected', pileId: target.pileId,
      gunId: target.gunId, parameters: structuredClone(fault), result,
    })
  }
  private soc(state: TargetState): number {
    const capacityWh = decimalToScaled(state.parameters.batteryCapacityKwh, 3)
    const addedBasisPoints = capacityWh === 0n ? 0n : state.energyWattMilliseconds * 10_000n / (capacityWh * 3_600_000n)
    return Math.min(100, state.parameters.initialSoc + Number(addedBasisPoints) / 100)
  }
  private recordParameterChange(target: ScenarioTarget, scope: string): void {
    const result = this.options.eventLog?.appendBusinessEvent({
      timestamp: this.options.now?.() ?? Date.now(), kind: 'scenario-parameters-updated', scope,
      pileId: target.pileId, gunId: target.gunId, result: 'PENDING_NEXT_INTERVAL',
    })
    if (result && typeof (result as PromiseLike<void>).then === 'function') {
      const flight = Promise.resolve(result)
      this.eventFlights.add(flight)
      void flight.finally(() => this.eventFlights.delete(flight)).catch(() => undefined)
    }
  }

  private scheduleTick(): void {
    if (this.closed || this.paused || this.timer !== undefined ||
      ![...this.states.values()].some((state) => state.mode === 'AUTO' && !state.stopped)) return
    const timer = this.scheduler.set(() => {
      if (this.timer !== timer) return
      this.timer = undefined
      this.advanceInterval(1_000)
      this.scheduleTick()
    }, 1_000)
    this.timer = timer
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.scheduler.clear(this.timer)
    this.timer = undefined
  }

  private stopRuntimeTarget(target: ScenarioTarget, state: TargetState): void {
    if (state.stopEffectStarted || !state.endCondition) return
    state.stopEffectStarted = true
    const cause = ({ SOC: 'soc-target', ENERGY: 'energy-target', AMOUNT: 'amount-target', DURATION: 'time-target' } as const)[state.endCondition.kind]
    const flight = Promise.resolve(this.options.runtimePort?.stopTarget?.(target, cause)).then(() => undefined)
    this.eventFlights.add(flight)
    void flight.finally(() => this.eventFlights.delete(flight)).catch(() => undefined)
  }
}

function decimalToScaled(value: string | number, digits: number): bigint {
  const text = typeof value === 'number' ? String(value) : value
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match || (match[2]?.length ?? 0) > digits) throw new TypeError(`Value ${text} exceeds ${digits} decimal places`)
  return BigInt(match[1]) * 10n ** BigInt(digits) + BigInt((match[2] ?? '').padEnd(digits, '0') || '0')
}

function parametersFromScenario(scenario: Scenario): RunningParameters {
  return {
    powerKw: Number(scenario.powerKw), batteryCapacityKwh: Number(scenario.batteryCapacityKwh),
    initialSoc: scenario.initialSoc, pricePerKwh: 1,
  }
}

function runtimeParametersFromScenario(scenario: Scenario): ScenarioRuntimeParameters {
  return {
    powerMode: scenario.powerMode,
    powerWatts: decimalToScaled(scenario.powerKw, 3),
    voltageTenths: decimalToScaled(scenario.voltageV, 1),
    currentTenths: decimalToScaled(scenario.currentA, 1),
    batteryCapacityWh: decimalToScaled(scenario.batteryCapacityKwh, 3),
    batteryTemperatureCelsius: scenario.batteryTemperatureCelsius,
    realtimeReportIntervalSeconds: scenario.realtimeReportIntervalSeconds,
    bmsReportIntervalSeconds: scenario.bms?.bmsReportIntervalSeconds,
    bms: scenario.bms ? structuredClone(scenario.bms) : null,
    initialSoc: scenario.initialSoc,
    targetSoc: scenario.targetSoc,
    speed: scenario.speed,
  }
}

function sumBuckets(
  record: BillRecord['record'],
  field: 'energyTenThousandths' | 'amountTenThousandths',
): bigint {
  return record.sharp[field] + record.peak[field] + record.flat[field] + record.valley[field]
}

function scenarioEndCondition(scenario?: Scenario): EndCondition | undefined {
  if (!scenario || scenario.endCondition === 'NONE') return undefined
  return { kind: scenario.endCondition, target: Number(scenario.endTarget), autoStop: true }
}

function isTransportFault(fault: ScenarioFault): fault is TransportFault {
  return ['CRC_CORRUPTION', 'SPLIT_WRITE', 'MERGE_FRAME', 'OMIT_HEARTBEAT', 'PLATFORM_RESPONSE_DELAY'].includes(fault.type)
}
function transportFaultMatches(fault: TransportFault, context: TransportWriteContext): boolean {
  if (fault.type === 'OMIT_HEARTBEAT') return context.type === 0x03
  if (fault.type === 'PLATFORM_RESPONSE_DELAY') return context.role === 'RESPONSE'
  return true
}

export type TransportFault = Extract<ScenarioFault,
  { type: 'CRC_CORRUPTION' | 'SPLIT_WRITE' | 'MERGE_FRAME' | 'OMIT_HEARTBEAT' | 'PLATFORM_RESPONSE_DELAY' }>
export interface TransportWriteContext {
  readonly pileId: string
  readonly gunId: string
  readonly type: number
  readonly role: 'ACTIVE' | 'RESPONSE'
  readonly sequence?: number
}

export class TransportFaultAdapter {
  private saved?: TransportFault
  private closed = false
  constructor(private readonly write: (
    chunk: Buffer,
    signal?: AbortSignal,
    context?: TransportWriteContext,
  ) => Promise<void>) {}
  get savedFault(): TransportFault | undefined { return this.saved ? structuredClone(this.saved) : undefined }
  setSavedFault(fault?: TransportFault): void { this.saved = fault ? structuredClone(fault) : undefined }

  async send(
    validFrame: Buffer,
    context: TransportWriteContext,
    oneShotOverride?: TransportFault,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.closed) throw new Error('Transport fault adapter is closed')
    if (signal?.aborted) throw new Error('Transport write aborted')
    if (!Buffer.isBuffer(validFrame)) throw new TypeError('Transport adapter requires encoded bytes')
    const fault = oneShotOverride ?? this.saved
    if (fault && !transportFaultMatches(fault, context)) {
      await this.write(Buffer.from(validFrame), signal, context)
      return
    }
    if (fault?.type === 'OMIT_HEARTBEAT') return
    if (fault?.type === 'PLATFORM_RESPONSE_DELAY') await new Promise((resolve) => setTimeout(resolve, fault.delayMs))
    const wire = Buffer.from(validFrame)
    if (fault?.type === 'MERGE_FRAME') {
      await this.write(Buffer.concat([wire, wire]), signal, context)
      return
    }
    if (fault?.type === 'CRC_CORRUPTION' && wire.length > 0) wire[wire.length - 1] ^= 0xff
    if (fault?.type === 'SPLIT_WRITE') {
      if (!Number.isInteger(fault.parts) || fault.parts < 2) throw new RangeError('Split parts must be at least two')
      for (let index = 0; index < fault.parts; index += 1) {
        const start = Math.floor(wire.length * index / fault.parts)
        const end = Math.floor(wire.length * (index + 1) / fault.parts)
        if (end > start) await this.write(wire.subarray(start, end), signal, context)
      }
      return
    }
    await this.write(wire, signal, context)
  }

  async flushPending(): Promise<void> {}

  close(error = new Error('Transport fault adapter closed')): void {
    void error
    if (this.closed) return
    this.closed = true
  }
}

function cloneBillRecord(bill: BillRecord): BillRecord {
  const cloned = structuredClone(bill)
  return {
    ...cloned,
    record: {
      ...cloned.record,
      transactionId: Buffer.from(bill.record.transactionId),
      physicalCard: Buffer.from(bill.record.physicalCard),
    },
  }
}
