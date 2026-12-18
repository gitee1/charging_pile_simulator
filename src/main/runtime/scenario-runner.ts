import { Buffer } from 'node:buffer'

import { scenarioSchema, type Scenario } from '../../core/domain/models'
import {
  injectFaultCommandSchema,
  TRANSPORT_FAULT_TYPES,
  transportFaultSchema,
  type ScenarioFault,
  type ScenarioScope,
  type ScenarioTarget,
  type TransportFault,
} from '../../core/domain/scenario-fault'
import { isScenarioSpeed } from '../../core/domain/scenario-speed'
import type { BillRecord } from '../../core/domain/gun-machine'
import type { ScenarioTemplateStore as PersistedScenarioTemplateStore } from '../persistence/scenario-template-store'

export type { ScenarioFault, ScenarioScope, ScenarioTarget, TransportFault } from '../../core/domain/scenario-fault'
export type PileType = ScenarioTarget['pileType']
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
  readonly batteryCapacityDeciWh: bigint
  readonly batteryTemperatureCelsius: number
  readonly realtimeReportIntervalSeconds: number
  readonly bmsReportIntervalSeconds?: number
  readonly bms: Scenario['bms']
  readonly initialSoc: number
  readonly targetSoc: number
  readonly speed: number
}
export interface ScenarioProgressSnapshot {
  readonly phase: 'idle' | 'waiting-for-auth' | 'waiting-for-plug' | 'starting' | 'charging' | 'settlement-pending'
  readonly transactionId?: string
  readonly totalEnergyTenThousandths: bigint
  readonly totalAmountTenThousandths: bigint
  readonly reachedAmountLimit4?: bigint
  readonly socPercent: number
  readonly elapsedMilliseconds: bigint
  readonly capturedAt: number
}
export interface ScenarioSnapshotUpdate {
  readonly target: ScenarioTarget
  readonly parameters: ScenarioRuntimeParameters
}
type EndCondition = {
  readonly kind: 'SOC' | 'ENERGY' | 'AMOUNT' | 'DURATION'
  readonly target: number
  readonly exactTarget?: bigint
  readonly autoStop: boolean
}
interface TargetState {
  generation: number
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
  progress?: ScenarioProgressSnapshot
  stopStatus?: 'REQUESTED' | 'RETRY_WAIT' | 'SETTLED'
  stopFailure?: Error
  stopFlight?: Promise<void>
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
export interface FaultInjectionSummary {
  readonly total: number
  readonly applied: number
  readonly queued: number
  readonly rejected: number
}
export interface ScenarioRuntimePort {
  applyFault(target: ScenarioTarget, fault: ScenarioFault): Promise<Exclude<FaultApplicationResult, 'QUEUED'>>
  hasTarget?(target: ScenarioTarget): boolean
  stopTarget?(target: ScenarioTarget, cause: ScenarioStopCause): Promise<boolean>
  readProgress?(target: ScenarioTarget): ScenarioProgressSnapshot | undefined
  applyScenarioSnapshots?(updates: readonly ScenarioSnapshotUpdate[]): boolean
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
function targetKey(target: ScenarioTarget): string { return `${target.pileId}\u0000${target.gunId}` }
function validateParameters(value: RunningParameters): RunningParameters {
  const power = decimalToScaled(value.powerKw, 3)
  const capacity = decimalToScaled(value.batteryCapacityKwh, 4)
  const price = decimalToScaled(value.pricePerKwh, 4)
  if (power > 999_999_999_999_999n || capacity > 9_999_999_999_999_999n ||
    price > 9_999_999_999_999_999n)
    throw new RangeError('Scenario parameter exceeds the 12-digit integer range')
  if (capacity <= 0n || !Number.isInteger(value.initialSoc) || value.initialSoc < 0 || value.initialSoc > 100)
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
  private readonly pendingScenarioKeys = new Set<string>()
  private readonly eventFlights = new Set<Promise<void>>()
  private readonly pendingFaults = new Map<string, ScenarioFault[]>()
  private readonly targets: ScenarioTarget[]
  private readonly templateStore: ScenarioTemplateStore
  private readonly scheduler: ScenarioScheduler
  private timer?: unknown
  private closed = false
  private readonly targetGenerations = new Map<string, number>()

  constructor(private readonly options: ScenarioRunnerOptions) {
    if (!isScenarioSpeed(options.speed)) throw new RangeError('Unsupported scenario speed')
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

  registerTargets(targets: readonly ScenarioTarget[]): void {
    if (this.closed) throw new Error('Scenario runner is closed')
    for (const target of targets) {
      const key = targetKey(target)
      const existing = this.targets.find((candidate) => targetKey(candidate) === key)
      if (existing && existing.pileType !== target.pileType) throw new Error(`Scenario target type changed: ${target.pileId}/${target.gunId}`)
      if (!existing) this.targets.push({ ...target })
    }
  }

  unregisterTargets(targets: readonly ScenarioTarget[]): void {
    const keys = new Set(targets.map(targetKey))
    for (let index = this.targets.length - 1; index >= 0; index -= 1) {
      if (keys.has(targetKey(this.targets[index]))) this.targets.splice(index, 1)
    }
    for (const key of keys) {
      this.scopedPending.delete(key)
      this.states.delete(key)
      this.scenarios.delete(key)
      this.pendingScenarioKeys.delete(key)
      this.pendingFaults.delete(key)
      this.targetGenerations.delete(key)
    }
    this.clearTimer()
    this.scheduleTick()
  }

  resolveScope(scope: ScenarioScope): ScenarioTarget[] {
    if (scope.kind === 'CURRENT_GUN') return [{ ...scope.target }]
    return this.targets.filter((target) => target.pileType === scope.target.pileType).map((target) => ({ ...target }))
  }

  async start(scope: ScenarioScope): Promise<void> {
    if (this.closed) throw new Error('Scenario runner is closed')
    const targets = this.resolveScope(scope)
    const alreadyRunning = targets.find((target) => {
      const state = this.states.get(targetKey(target))
      return state && (!state.stopped || state.stopFlight !== undefined)
    })
    if (alreadyRunning)
      throw new Error(`Scenario target is already running: ${alreadyRunning.pileId}/${alreadyRunning.gunId}`)
    for (const target of targets) {
      const key = targetKey(target)
      const parameters = this.scopedPending.get(key) ?? this.pending
      const scenario = this.scenarios.get(key)
      const generation = (this.targetGenerations.get(key) ?? 0) + 1
      this.targetGenerations.set(key, generation)
      this.states.set(key, {
        generation, stageIndex: 0, parameters: { ...parameters }, energyWattMilliseconds: 0n,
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
    const rejectedFaults: Promise<void>[] = []
    for (const target of this.targets) {
      const state = this.states.get(targetKey(target))
      if (!state) continue
      const retained: ScenarioFault[] = []
      for (const fault of state.faults) {
        if (fault.type !== 'MERGE_FRAME') {
          retained.push(fault)
          continue
        }
        rejectedFaults.push(Promise.resolve(this.options.eventLog?.appendBusinessEvent({
          timestamp: this.options.now?.() ?? Date.now(), kind: 'fault-unapplied',
          pileId: target.pileId, gunId: target.gunId, parameters: structuredClone(fault), result: 'REJECTED',
        })).then(() => undefined))
      }
      state.faults = retained
    }
    await Promise.all([...this.eventFlights, ...rejectedFaults])
    const failures = [...this.states.values()]
      .filter((state) => state.stopStatus !== 'SETTLED' && state.stopFailure)
      .map((state) => state.stopFailure as Error)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'Scenario stops were not acknowledged')
  }

  nextStage(target: ScenarioTarget): void {
    const state = this.requireState(target)
    if (state.stopFlight) return
    const stages = STAGES[target.pileType]
    state.stageIndex = Math.min(state.stageIndex + 1, stages.length - 1)
    this.applyDeferredStartFailure(state)
    if (state.stageIndex === stages.length - 1) state.stopped = true
  }

  advanceInterval(realMilliseconds: number): void {
    if (this.paused) return
    if (!Number.isSafeInteger(realMilliseconds) || realMilliseconds < 0)
      throw new RangeError('Interval must be a non-negative safe integer')
    const progressSnapshots = new Map<string, ScenarioProgressSnapshot>()
    for (const target of this.targets) {
      const state = this.states.get(targetKey(target))
      if (!state || state.stopped) continue
      const progress = this.options.runtimePort?.readProgress?.(target)
      if (progress) progressSnapshots.set(targetKey(target), structuredClone(progress))
    }
    const updates: ScenarioSnapshotUpdate[] = []
    for (const target of this.targets) {
      const state = this.states.get(targetKey(target))
      if (!state || state.stopped) continue
      const nextParameters = { ...(this.scopedPending.get(targetKey(target)) ?? this.pending) }
      if (state.runtimeParameters) {
        const pendingScenario = this.pendingScenarioKeys.has(targetKey(target))
          ? this.scenarios.get(targetKey(target))
          : undefined
        const parameters = pendingScenario
          ? runtimeParametersFromScenario(pendingScenario)
          : {
              ...state.runtimeParameters,
              powerWatts: decimalToScaled(nextParameters.powerKw, 3),
              batteryCapacityDeciWh: decimalToScaled(nextParameters.batteryCapacityKwh, 4),
              initialSoc: nextParameters.initialSoc,
            }
        if (!sameRuntimeParameters(state.runtimeParameters, parameters)) updates.push({ target, parameters })
      }
    }
    if (updates.length > 0 && this.options.runtimePort?.applyScenarioSnapshots?.(updates) === false) {
      this.recordScenarioPublishFailure(updates)
      return
    }
    for (const target of this.targets) {
      const state = this.states.get(targetKey(target))
      if (!state || state.stopped) continue
      state.parameters = { ...(this.scopedPending.get(targetKey(target)) ?? this.pending) }
      const update = updates.find(({ target: candidate }) => targetKey(candidate) === targetKey(target))
      if (update) state.runtimeParameters = structuredClone(update.parameters)
      if (this.pendingScenarioKeys.delete(targetKey(target))) {
        const scenario = this.scenarios.get(targetKey(target))
        if (scenario) {
          state.mode = scenario.mode
          state.speed = scenario.speed
          state.endCondition = scenarioEndCondition(scenario)
        }
      }
      const progress = progressSnapshots.get(targetKey(target))
      if (progress) state.progress = structuredClone(progress)
      const stages = STAGES[target.pileType]
      const chargingStage = target.pileType === 'AC' ? 'AC_CHARGING' : 'DC_CHARGING'
      const charging = stages[state.stageIndex] === chargingStage
      let enteredStopping = false
      if (charging) {
        const simulatedMilliseconds = BigInt(realMilliseconds) * BigInt(state.speed)
        const deltaWattMilliseconds = decimalToScaled(state.parameters.powerKw, 3) * simulatedMilliseconds
        state.elapsedMilliseconds += simulatedMilliseconds
        state.energyWattMilliseconds += deltaWattMilliseconds
        state.amountNumerator += deltaWattMilliseconds * decimalToScaled(state.parameters.pricePerKwh, 4)
        if (this.reachedTarget(state) && state.endCondition?.autoStop) {
          state.stageIndex = stages.length - 2
          enteredStopping = true
          if (this.options.runtimePort?.stopTarget) this.stopRuntimeTarget(target, state)
        }
      }
      const stopping = stages[state.stageIndex] === stages[stages.length - 2]
      if (stopping) {
        if (!this.options.runtimePort?.stopTarget && !enteredStopping) {
          state.stageIndex = stages.length - 1
          state.stopped = true
        } else if (state.stopStatus === 'RETRY_WAIT') this.stopRuntimeTarget(target, state)
        continue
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
    const updates = this.resolveScope(scope).map((target) => {
      const key = targetKey(target)
      const base = this.scopedPending.get(key) ?? this.states.get(key)?.parameters ?? this.pending
      return { target, key, parameters: validateParameters({ ...base, ...parameters }) }
    })
    for (const { target, key, parameters: next } of updates) {
      this.scopedPending.set(key, next)
      this.recordParameterChange(target, scope.kind)
    }
  }

  snapshot(target: ScenarioTarget) {
    const state = this.requireState(target)
    const energy4 = state.progress?.totalEnergyTenThousandths ?? state.energyWattMilliseconds / 360_000n
    const amount4 = state.progress?.totalAmountTenThousandths ?? state.amountNumerator / 3_600_000_000n
    const elapsedMilliseconds = state.progress?.elapsedMilliseconds ?? state.elapsedMilliseconds
    const elapsedSeconds = Number(elapsedMilliseconds / 1_000n)
    const soc = state.progress?.socPercent ?? this.soc(state)
    return {
      stage: STAGES[target.pileType][state.stageIndex], parameters: { ...state.parameters },
      energyKwh: Number(energy4) / 10_000, amount: Number(amount4) / 10_000, elapsedSeconds,
      energyTenThousandths: energy4, amountTenThousandths: amount4,
      elapsedMilliseconds, soc, stopped: state.stopped, faults: [...state.faults],
      failureReason: state.failureReason,
    }
  }

  applyScenario(input: Scenario, scope: ScenarioScope): void {
    const scenario = scenarioSchema.parse(input)
    if (!isScenarioSpeed(scenario.speed)) throw new RangeError('Unsupported scenario speed')
    const targets = this.resolveScope(scope)
    const updates = targets.map((target) => ({ target, parameters: runtimeParametersFromScenario(scenario) }))
    for (const target of targets) {
      if (scenario.pileType !== 'BOTH' && scenario.pileType !== target.pileType)
        throw new TypeError('Scenario pile type does not match target')
    }
    const hasActiveOrder = targets.some((target) => {
      const progress = this.options.runtimePort?.readProgress?.(target)
      return progress !== undefined && progress.phase !== 'idle'
    })
    const allTargetsRegistered = targets.every((target) =>
      this.options.runtimePort?.hasTarget?.(target) ?? this.states.has(targetKey(target)))
    if (!hasActiveOrder && allTargetsRegistered) {
      if (this.options.runtimePort?.applyScenarioSnapshots?.(updates) === false)
        throw new Error('Scenario runtime rejected the atomic snapshot update')
    }
    for (const target of targets) {
      const key = targetKey(target)
      this.scenarios.set(key, structuredClone(scenario))
      const parameters = parametersFromScenario(scenario)
      this.scopedPending.set(key, parameters)
      const state = this.states.get(key)
      if (state) {
        if (hasActiveOrder) {
          this.pendingScenarioKeys.add(key)
        } else {
          state.mode = scenario.mode
          state.speed = scenario.speed
          state.endCondition = scenarioEndCondition(scenario)
          state.runtimeParameters = runtimeParametersFromScenario(scenario)
        }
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

  activeAmountLimit4(target: ScenarioTarget): bigint | undefined {
    const state = this.states.get(targetKey(target))
    if (!state || state.stopped || state.mode !== 'AUTO') return undefined
    const condition = state.endCondition
    return condition?.kind === 'AMOUNT' && condition.autoStop
      ? condition.exactTarget ?? decimalToScaled(condition.target, 4)
      : undefined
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
    await this.injectFaultWithResult(scope, fault)
  }

  async injectFaultWithResult(scope: ScenarioScope, fault: ScenarioFault): Promise<FaultInjectionSummary> {
    const command = injectFaultCommandSchema.parse({ scope, fault })
    const targets = this.resolveScope(command.scope)
    let applied = 0
    let queued = 0
    let rejected = 0
    for (const target of targets) {
      const ownedFault = structuredClone(command.fault)
      const state = this.states.get(targetKey(target))
      if (!state) {
        const queue = this.pendingFaults.get(targetKey(target)) ?? []
        queue.push(ownedFault)
        this.pendingFaults.set(targetKey(target), queue)
        await this.logFault(target, ownedFault, 'QUEUED')
        queued += 1
      } else if (await this.applyFault(target, ownedFault) === 'APPLIED') applied += 1
      else rejected += 1
    }
    return { total: targets.length, applied, queued, rejected }
  }

  shouldOmitBms(target: ScenarioTarget, at = this.options.now?.() ?? Date.now()): boolean {
    const state = this.states.get(targetKey(target))
    return state !== undefined && at < (state.bmsTimeoutUntil ?? Number.NEGATIVE_INFINITY)
  }

  takeTransportFault(target: ScenarioTarget, context: TransportWriteContext): TransportFault | undefined {
    const state = this.states.get(targetKey(target))
    if (!state) return undefined
    const index = state.faults.findIndex((fault) => isTransportFault(fault) && fault.type !== 'MERGE_FRAME' &&
      transportFaultMatches(fault, context))
    if (index < 0) return undefined
    return state.faults.splice(index, 1)[0] as TransportFault
  }

  takeBatchTransportFault(
    target: ScenarioTarget,
    contexts: readonly TransportWriteContext[],
  ): Extract<TransportFault, { type: 'MERGE_FRAME' }> | undefined {
    if (contexts.length < 2 || !contexts.some((context, index) => index > 0 && context.type !== contexts[0].type))
      return undefined
    const state = this.states.get(targetKey(target))
    if (!state) return undefined
    if (state.faults.some((fault) => isTransportFault(fault) && fault.type !== 'MERGE_FRAME' &&
      contexts.some((context) => transportFaultMatches(fault, context)))) return undefined
    const index = state.faults.findIndex((fault) => fault.type === 'MERGE_FRAME')
    if (index < 0) return undefined
    return state.faults.splice(index, 1)[0] as Extract<TransportFault, { type: 'MERGE_FRAME' }>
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
      case 'SOC': return (state.progress?.socPercent ?? this.soc(state)) >= condition.target
      case 'ENERGY': return state.progress
        ? state.progress.totalEnergyTenThousandths >= (condition.exactTarget ?? decimalToScaled(condition.target, 4))
        : state.energyWattMilliseconds >= (condition.exactTarget ?? decimalToScaled(condition.target, 4)) * 360_000n
      case 'AMOUNT': {
        const target4 = condition.exactTarget ?? decimalToScaled(condition.target, 4)
        return state.progress
          ? state.progress.reachedAmountLimit4 === target4 || state.progress.totalAmountTenThousandths >= target4
          : state.amountNumerator >= target4 * 3_600_000_000n
      }
      case 'DURATION': return (state.progress?.elapsedMilliseconds ?? state.elapsedMilliseconds) >=
        (condition.exactTarget ?? decimalToScaled(condition.target, 0) * 1_000n)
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
  private async applyFault(target: ScenarioTarget, fault: ScenarioFault): Promise<Exclude<FaultApplicationResult, 'QUEUED'>> {
    const state = this.requireState(target)
    const result = await this.options.runtimePort?.applyFault(target, structuredClone(fault)) ?? 'APPLIED'
    if (result === 'APPLIED') {
      state.faults.push(structuredClone(fault))
      if (fault.type === 'START_FAILURE') {
        if (fault.timing === 'IMMEDIATE') this.failStart(state)
        else state.pendingStartFailure = true
      }
      if (fault.type === 'EMERGENCY_STOP') state.stopped = true
      if (fault.type === 'CHARGING_ABORT') state.stopped = true
      if (fault.type === 'BMS_TIMEOUT') state.bmsTimeoutUntil = (this.options.now?.() ?? Date.now()) + fault.durationMs
      if (fault.type === 'BILL_DELAY') state.billDelayMs = fault.delayMs
      if (fault.type === 'DUPLICATE_BILL') state.duplicateBill = true
      if (fault.type === 'WRONG_TRANSACTION_ID') state.transactionIdOverride = fault.value
      if (fault.type === 'WRONG_STOP_REASON') state.stopReasonOverride = fault.value
      if (fault.type === 'ILLEGAL_PERIOD_TOTALS') state.illegalPeriodTotals = structuredClone(fault)
    }
    await this.logFault(target, fault, result)
    return result
  }
  private async logFault(target: ScenarioTarget, fault: ScenarioFault, result: FaultApplicationResult): Promise<void> {
    await this.options.eventLog?.appendBusinessEvent({
      timestamp: this.options.now?.() ?? Date.now(), kind: 'fault-injected', pileId: target.pileId,
      gunId: target.gunId, parameters: structuredClone(fault), result,
    })
  }
  private soc(state: TargetState): number {
    const capacityDeciWh = decimalToScaled(state.parameters.batteryCapacityKwh, 4)
    const addedBasisPoints = capacityDeciWh === 0n
      ? 0n
      : state.energyWattMilliseconds * 10_000n / (capacityDeciWh * 360_000n)
    return Math.min(100, state.parameters.initialSoc + Number(addedBasisPoints) / 100)
  }
  private recordParameterChange(target: ScenarioTarget, scope: string): void {
    try {
      const result = this.options.eventLog?.appendBusinessEvent({
        timestamp: this.options.now?.() ?? Date.now(), kind: 'scenario-parameters-updated', scope,
        pileId: target.pileId, gunId: target.gunId, result: 'PENDING_NEXT_INTERVAL',
      })
      if (result && typeof (result as PromiseLike<void>).then === 'function') {
        const flight = Promise.resolve(result).catch(() => undefined)
        this.eventFlights.add(flight)
        void flight.finally(() => this.eventFlights.delete(flight)).catch(() => undefined)
      }
    } catch {
      // A diagnostic observer cannot prevent a validated parameter update.
    }
  }

  private scheduleTick(): void {
    if (this.closed || this.paused || this.timer !== undefined ||
      ![...this.states.values()].some((state) => state.mode === 'AUTO' && !state.stopped)) return
    const timer = this.scheduler.set(() => {
      if (this.timer !== timer) return
      this.timer = undefined
      try {
        this.advanceInterval(1_000)
      } catch (error) {
        this.recordTickFailure(error)
      } finally {
        this.scheduleTick()
      }
    }, 1_000)
    this.timer = timer
  }

  private recordTickFailure(error: unknown): void {
    try {
      const result = this.options.eventLog?.appendBusinessEvent({
        timestamp: this.options.now?.() ?? Date.now(), kind: 'scenario-tick-failed',
        result: 'RETRY_NEXT_INTERVAL', error: asError(error).message,
      })
      if (result && typeof (result as PromiseLike<void>).then === 'function')
        void Promise.resolve(result).catch(() => undefined)
    } catch {
      // Tick recovery must continue even when its diagnostic observer fails.
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.scheduler.clear(this.timer)
    this.timer = undefined
  }

  private stopRuntimeTarget(target: ScenarioTarget, state: TargetState): void {
    if (state.stopFlight || state.stopStatus === 'REQUESTED' || state.stopStatus === 'SETTLED' || !state.endCondition) return
    state.stopStatus = 'REQUESTED'
    const key = targetKey(target)
    const generation = state.generation
    const isCurrent = (): boolean => this.states.get(key) === state && state.generation === generation
    const cause = ({ SOC: 'soc-target', ENERGY: 'energy-target', AMOUNT: 'amount-target', DURATION: 'time-target' } as const)[state.endCondition.kind]
    const flight = Promise.resolve().then(() => this.options.runtimePort?.stopTarget?.(target, cause)).then(
      (acknowledged) => {
        if (!isCurrent()) return
        if (acknowledged) {
          state.stopStatus = 'SETTLED'
          state.stopFailure = undefined
          state.stageIndex = STAGES[target.pileType].length - 1
          state.stopped = true
          return
        }
        return this.recordStopFailure(target, state, new Error('Scenario stop was not acknowledged'))
      },
      (error: unknown) => isCurrent() ? this.recordStopFailure(target, state, asError(error)) : undefined,
    ).finally(() => {
      if (isCurrent() && state.stopFlight === flight) state.stopFlight = undefined
    })
    state.stopFlight = flight
    this.eventFlights.add(flight)
    void flight.finally(() => this.eventFlights.delete(flight)).catch(() => undefined)
  }

  private recordStopFailure(target: ScenarioTarget, state: TargetState, error: Error): void {
    state.stopStatus = 'RETRY_WAIT'
    state.stopFailure = error
    const flight = Promise.resolve(this.options.eventLog?.appendBusinessEvent({
        timestamp: this.options.now?.() ?? Date.now(), kind: 'scenario-stop-failed',
        pileId: target.pileId, gunId: target.gunId, result: 'RETRY_WAIT', error: error.message,
      })).then(() => undefined)
    this.eventFlights.add(flight)
    void flight.finally(() => this.eventFlights.delete(flight)).catch(() => undefined)
  }

  private recordScenarioPublishFailure(updates: readonly ScenarioSnapshotUpdate[]): void {
    for (const { target } of updates) {
      const result = this.options.eventLog?.appendBusinessEvent({
        timestamp: this.options.now?.() ?? Date.now(), kind: 'scenario-update-deferred',
        pileId: target.pileId, gunId: target.gunId, result: 'RETRY_NEXT_INTERVAL',
      })
      if (result && typeof (result as PromiseLike<void>).then === 'function') {
        const flight = Promise.resolve(result)
        this.eventFlights.add(flight)
        void flight.finally(() => this.eventFlights.delete(flight)).catch(() => undefined)
      }
    }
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
    batteryCapacityDeciWh: decimalToScaled(scenario.batteryCapacityKwh, 4),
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
  if (scenario.endCondition === 'SOC')
    return { kind: 'SOC', target: scenario.targetSoc, autoStop: true }
  if (scenario.endCondition === 'DURATION')
    return { kind: 'DURATION', target: 0, exactTarget: BigInt(scenario.endTarget) * 1_000n, autoStop: true }
  return {
    kind: scenario.endCondition,
    target: 0,
    exactTarget: decimalToScaled(scenario.endTarget, 4),
    autoStop: true,
  }
}

function isTransportFault(fault: ScenarioFault): fault is TransportFault {
  return TRANSPORT_FAULT_TYPES.includes(fault.type as TransportFault['type'])
}
function transportFaultMatches(fault: TransportFault, context: TransportWriteContext): boolean {
  if (fault.type === 'OMIT_FRAME') return context.role === fault.role && context.type === fault.messageType
  if (fault.type === 'PLATFORM_RESPONSE_DELAY') return context.role === 'RESPONSE'
  return true
}

export interface TransportWriteContext {
  readonly pileId: string
  readonly gunId: string
  readonly type: number
  readonly role: 'ACTIVE' | 'RESPONSE'
  readonly sequence?: number
}
export type TransportFaultProvider = (context: TransportWriteContext) => TransportFault | undefined
export interface TransportBatchFrame {
  readonly wire: Buffer
  readonly context: TransportWriteContext
}

export class TransportFaultAdapter {
  private saved?: TransportFault
  private closed = false
  private readonly lifecycle = new AbortController()
  constructor(private readonly write: (
    chunk: Buffer,
    signal?: AbortSignal,
    context?: TransportWriteContext | readonly TransportWriteContext[],
  ) => Promise<void>) {}
  get savedFault(): TransportFault | undefined { return this.saved ? structuredClone(this.saved) : undefined }
  setSavedFault(fault?: TransportFault): void {
    this.saved = fault ? transportFaultSchema.parse(fault) : undefined
  }

  async send(
    validFrame: Buffer,
    context: TransportWriteContext,
    oneShotOverride?: TransportFault,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.closed) throw new Error('Transport fault adapter is closed')
    if (signal?.aborted) throw new Error('Transport write aborted')
    if (!Buffer.isBuffer(validFrame)) throw new TypeError('Transport adapter requires encoded bytes')
    const fault = oneShotOverride
      ? transportFaultSchema.parse(oneShotOverride)
      : this.saved
    if (fault && !transportFaultMatches(fault, context)) {
      await this.write(Buffer.from(validFrame), signal, context)
      return
    }
    if (fault?.type === 'OMIT_FRAME') return
    if (fault?.type === 'PLATFORM_RESPONSE_DELAY') await this.delay(fault.delayMs, signal)
    const wire = Buffer.from(validFrame)
    if (fault?.type === 'MERGE_FRAME') {
      await this.write(wire, signal, context)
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

  sendBatch(
    frames: readonly TransportBatchFrame[],
    oneShotOverride?: TransportFault,
    signal?: AbortSignal,
  ): readonly Promise<void>[] {
    if (this.closed) return frames.map(() => Promise.reject(new Error('Transport fault adapter is closed')))
    if (frames.length < 2) return frames.map(({ wire, context }) => this.send(wire, context, oneShotOverride, signal))
    const fault = oneShotOverride
      ? transportFaultSchema.parse(oneShotOverride)
      : this.saved
    const distinct = frames.some((frame, index) => index > 0 &&
      (frame.context.type !== frames[0].context.type || !frame.wire.equals(frames[0].wire)))
    if (fault?.type !== 'MERGE_FRAME' || !distinct) {
      return frames.map(({ wire, context }, index) => this.send(
        wire, context, index === 0 ? oneShotOverride : undefined, signal,
      ))
    }
    const shared = this.write(
      Buffer.concat(frames.map(({ wire }) => Buffer.from(wire))),
      signal,
      frames.map(({ context }) => ({ ...context })),
    )
    return frames.map(() => shared.then(() => undefined))
  }

  async flushPending(): Promise<void> {}

  close(error = new Error('Transport fault adapter closed')): void {
    if (this.closed) return
    this.closed = true
    this.lifecycle.abort(error)
  }

  private delay(delayMs: number, callerSignal?: AbortSignal): Promise<void> {
    const lifecycleSignal = this.lifecycle.signal
    if (this.closed || lifecycleSignal.aborted)
      return Promise.reject(abortReason(lifecycleSignal, 'Transport fault adapter is closed'))
    if (callerSignal?.aborted)
      return Promise.reject(abortReason(callerSignal, 'Transport write aborted'))
    return new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        lifecycleSignal.removeEventListener('abort', onLifecycleAbort)
        callerSignal?.removeEventListener('abort', onCallerAbort)
      }
      const finish = (): void => { cleanup(); resolve() }
      const onLifecycleAbort = (): void => { cleanup(); reject(abortReason(lifecycleSignal, 'Transport fault adapter closed')) }
      const onCallerAbort = (): void => { cleanup(); reject(abortReason(callerSignal, 'Transport write aborted')) }
      const timer = setTimeout(finish, delayMs)
      lifecycleSignal.addEventListener('abort', onLifecycleAbort, { once: true })
      callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
    })
  }
}

function abortReason(signal: AbortSignal | undefined, fallback: string): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error(fallback)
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

function asError(value: unknown): Error { return value instanceof Error ? value : new Error(String(value)) }

function sameRuntimeParameters(a: ScenarioRuntimeParameters, b: ScenarioRuntimeParameters): boolean {
  return a.powerMode === b.powerMode && a.powerWatts === b.powerWatts &&
    a.voltageTenths === b.voltageTenths && a.currentTenths === b.currentTenths &&
    a.batteryCapacityDeciWh === b.batteryCapacityDeciWh &&
    a.batteryTemperatureCelsius === b.batteryTemperatureCelsius &&
    a.realtimeReportIntervalSeconds === b.realtimeReportIntervalSeconds &&
    a.bmsReportIntervalSeconds === b.bmsReportIntervalSeconds &&
    a.initialSoc === b.initialSoc && a.targetSoc === b.targetSoc && a.speed === b.speed &&
    JSON.stringify(a.bms) === JSON.stringify(b.bms)
}
