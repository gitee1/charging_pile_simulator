import { Buffer } from 'node:buffer'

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
export type ScenarioFault =
  | { readonly type: 'START_FAILURE'; readonly timing: 'IMMEDIATE' | 'NEXT_STAGE' }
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
  | { readonly type: 'ILLEGAL_PERIOD_TOTALS'; readonly energyKwh: number; readonly amount: number }

type EndCondition = { readonly kind: 'SOC' | 'ENERGY' | 'AMOUNT' | 'DURATION'; readonly target: number; readonly autoStop: boolean }
interface TargetState {
  stageIndex: number
  parameters: RunningParameters
  energyKwh: number
  amount: number
  elapsedSeconds: number
  soc: number
  stopped: boolean
  faults: ScenarioFault[]
  pendingStartFailure: boolean
  failureReason?: 'START_FAILURE'
  bmsTimeoutUntil?: number
  billDelayMs?: number
  duplicateBill?: boolean
  transactionIdOverride?: string
  stopReasonOverride?: number
  illegalPeriodTotals?: { energyKwh: number; amount: number }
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
  private readonly targets: readonly ScenarioTarget[]
  private readonly templateStore: ScenarioTemplateStore

  constructor(private readonly options: ScenarioRunnerOptions) {
    if (!SPEEDS.has(options.speed) || !Number.isInteger(options.speed)) throw new RangeError('Unsupported scenario speed')
    this.speed = options.speed
    this.mode = options.mode
    this.endCondition = options.endCondition
    this.targets = options.targets.map((target) => ({ ...target }))
    this.pending = validateParameters({ ...DEFAULT_PARAMETERS, ...options.parameters })
    this.templateStore = options.templateStore ?? new InMemoryScenarioTemplateStore()
  }

  get pendingParameters(): Readonly<RunningParameters> { return { ...this.pending } }

  resolveScope(scope: ScenarioScope): ScenarioTarget[] {
    if (scope.kind === 'CURRENT_GUN') return [{ ...scope.target }]
    return this.targets.filter((target) => target.pileType === scope.target.pileType).map((target) => ({ ...target }))
  }

  start(scope: ScenarioScope): void {
    for (const target of this.resolveScope(scope)) {
      const parameters = this.scopedPending.get(targetKey(target)) ?? this.pending
      this.states.set(targetKey(target), {
        stageIndex: 0, parameters: { ...parameters }, energyKwh: 0, amount: 0,
        elapsedSeconds: 0, soc: parameters.initialSoc, stopped: false, faults: [], pendingStartFailure: false,
      })
    }
  }

  pause(): void { this.paused = true }
  resume(): void { this.paused = false }

  nextStage(target: ScenarioTarget): void {
    const state = this.requireState(target)
    const stages = STAGES[target.pileType]
    state.stageIndex = Math.min(state.stageIndex + 1, stages.length - 1)
    this.applyDeferredStartFailure(state)
    if (state.stageIndex === stages.length - 1) state.stopped = true
  }

  advanceInterval(realMilliseconds: number): void {
    if (this.paused) return
    if (!Number.isFinite(realMilliseconds) || realMilliseconds < 0) throw new RangeError('Interval must be non-negative')
    for (const target of this.targets) {
      const state = this.states.get(targetKey(target))
      if (!state || state.stopped) continue
      state.parameters = { ...(this.scopedPending.get(targetKey(target)) ?? this.pending) }
      const stages = STAGES[target.pileType]
      const chargingStage = target.pileType === 'AC' ? 'AC_CHARGING' : 'DC_CHARGING'
      const charging = stages[state.stageIndex] === chargingStage
      if (charging) {
        const seconds = (realMilliseconds / 1_000) * this.speed
        const energy = state.parameters.powerKw * seconds / 3_600
        state.elapsedSeconds += seconds
        state.energyKwh += energy
        state.amount += energy * state.parameters.pricePerKwh
        state.soc = Math.min(100, state.parameters.initialSoc + state.energyKwh / state.parameters.batteryCapacityKwh * 100)
        if (this.reachedTarget(state) && this.endCondition?.autoStop)
          state.stageIndex = stages.length - 2
      }
      if (this.mode === 'AUTO' && !state.stopped && !charging) {
        state.stageIndex = Math.min(state.stageIndex + 1, stages.length - 1)
        this.applyDeferredStartFailure(state)
        if (state.stageIndex === stages.length - 1) state.stopped = true
      }
    }
  }

  updateParameters(parameters: Partial<RunningParameters>, scope?: ScenarioScope): void {
    if (!scope) {
      this.pending = validateParameters({ ...this.pending, ...parameters })
      return
    }
    for (const target of this.resolveScope(scope)) {
      const key = targetKey(target)
      const base = this.scopedPending.get(key) ?? this.states.get(key)?.parameters ?? this.pending
      this.scopedPending.set(key, validateParameters({ ...base, ...parameters }))
    }
  }

  snapshot(target: ScenarioTarget) {
    const state = this.requireState(target)
    return {
      stage: STAGES[target.pileType][state.stageIndex], parameters: { ...state.parameters },
      energyKwh: state.energyKwh, amount: state.amount, elapsedSeconds: state.elapsedSeconds,
      soc: state.soc, stopped: state.stopped, faults: [...state.faults],
      failureReason: state.failureReason,
    }
  }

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
      state?.faults.push(structuredClone(fault))
      if (fault.type === 'START_FAILURE' && state) {
        if (fault.timing === 'IMMEDIATE') this.failStart(state)
        else state.pendingStartFailure = true
      }
      if (fault.type === 'EMERGENCY_STOP' && state) state.stopped = true
      if (fault.type === 'BMS_TIMEOUT' && state) state.bmsTimeoutUntil = (this.options.now?.() ?? Date.now()) + fault.durationMs
      if (fault.type === 'BILL_DELAY' && state) state.billDelayMs = fault.delayMs
      if (fault.type === 'DUPLICATE_BILL' && state) state.duplicateBill = true
      if (fault.type === 'WRONG_TRANSACTION_ID' && state) state.transactionIdOverride = fault.value
      if (fault.type === 'WRONG_STOP_REASON' && state) state.stopReasonOverride = fault.value
      if (fault.type === 'ILLEGAL_PERIOD_TOTALS' && state)
        state.illegalPeriodTotals = { energyKwh: fault.energyKwh, amount: fault.amount }
      await this.options.eventLog?.appendBusinessEvent({
        timestamp: this.options.now?.() ?? Date.now(), kind: 'fault-injected', pileId: target.pileId,
        gunId: target.gunId, parameters: structuredClone(fault), result: state ? 'APPLIED' : 'QUEUED',
      })
    }
  }

  shouldOmitBms(target: ScenarioTarget, at = this.options.now?.() ?? Date.now()): boolean {
    return at < (this.requireState(target).bmsTimeoutUntil ?? Number.NEGATIVE_INFINITY)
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

  private requireState(target: ScenarioTarget): TargetState {
    const state = this.states.get(targetKey(target))
    if (!state) throw new Error(`Scenario target is not running: ${target.pileId}/${target.gunId}`)
    return state
  }
  private reachedTarget(state: TargetState): boolean {
    if (!this.endCondition) return false
    switch (this.endCondition.kind) {
      case 'SOC': return state.soc >= this.endCondition.target
      case 'ENERGY': return state.energyKwh >= this.endCondition.target
      case 'AMOUNT': return state.amount >= this.endCondition.target
      case 'DURATION': return state.elapsedSeconds >= this.endCondition.target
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
}

type TransportFault = Extract<ScenarioFault,
  { type: 'CRC_CORRUPTION' | 'SPLIT_WRITE' | 'MERGE_FRAME' | 'OMIT_HEARTBEAT' | 'PLATFORM_RESPONSE_DELAY' }>

export class TransportFaultAdapter {
  private saved?: TransportFault
  private mergePending?: Buffer
  constructor(private readonly write: (chunk: Buffer) => Promise<void>) {}
  get savedFault(): TransportFault | undefined { return this.saved ? structuredClone(this.saved) : undefined }
  setSavedFault(fault?: TransportFault): void { this.saved = fault ? structuredClone(fault) : undefined }

  async send(validFrame: Buffer, oneShotOverride?: TransportFault): Promise<void> {
    if (!Buffer.isBuffer(validFrame)) throw new TypeError('Transport adapter requires encoded bytes')
    if (this.mergePending) {
      const merged = Buffer.concat([this.mergePending, validFrame])
      this.mergePending = undefined
      await this.write(merged)
      return
    }
    const fault = oneShotOverride ?? this.saved
    if (fault?.type === 'OMIT_HEARTBEAT') return
    if (fault?.type === 'PLATFORM_RESPONSE_DELAY') await new Promise((resolve) => setTimeout(resolve, fault.delayMs))
    const wire = Buffer.from(validFrame)
    if (fault?.type === 'MERGE_FRAME') {
      this.mergePending = wire
      return
    }
    if (fault?.type === 'CRC_CORRUPTION' && wire.length > 0) wire[wire.length - 1] ^= 0xff
    if (fault?.type === 'SPLIT_WRITE') {
      if (!Number.isInteger(fault.parts) || fault.parts < 2) throw new RangeError('Split parts must be at least two')
      for (let index = 0; index < fault.parts; index += 1) {
        const start = Math.floor(wire.length * index / fault.parts)
        const end = Math.floor(wire.length * (index + 1) / fault.parts)
        if (end > start) await this.write(wire.subarray(start, end))
      }
      return
    }
    await this.write(wire)
  }
}
