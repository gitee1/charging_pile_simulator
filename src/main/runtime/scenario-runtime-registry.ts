import type { GunCode } from '../../core/protocol/messages'
import type { ScenarioFault, ScenarioTarget } from '../../core/domain/scenario-fault'
import type { PileRuntime } from './pile-runtime'
import type {
  FaultApplicationResult,
  ScenarioRuntimePort,
  ScenarioProgressSnapshot,
  ScenarioSnapshotUpdate,
  ScenarioStopCause,
} from './scenario-runner'

export class ScenarioRuntimeRegistry implements ScenarioRuntimePort {
  private readonly runtimes = new Map<string, PileRuntime>()
  private closed = false

  register(runtime: PileRuntime): void {
    if (this.closed) throw new Error('Scenario runtime registry is closed')
    const existing = this.runtimes.get(runtime.options.pileCode)
    if (existing && existing !== runtime)
      throw new Error(`Pile code ${runtime.options.pileCode} is already registered`)
    this.runtimes.set(runtime.options.pileCode, runtime)
  }
  hasTarget(target: ScenarioTarget): boolean {
    const runtime = this.runtimes.get(target.pileId)
    return runtime?.guns.has(target.gunId as GunCode) ?? false
  }
  unregister(runtime: PileRuntime): void {
    if (this.runtimes.get(runtime.options.pileCode) === runtime)
      this.runtimes.delete(runtime.options.pileCode)
  }
  async stopAll(): Promise<void> {
    this.closed = true
    const runtimes = [...this.runtimes.values()]
    this.runtimes.clear()
    const results = await Promise.allSettled(runtimes.map((runtime) => runtime.stop()))
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failures.length === 1) throw failures[0].reason
    if (failures.length > 1) throw new AggregateError(failures.map(({ reason }) => reason), 'Scenario runtimes failed to stop')
  }
  async applyFault(target: ScenarioTarget, fault: ScenarioFault): Promise<Exclude<FaultApplicationResult, 'QUEUED'>> {
    const runtime = this.runtimes.get(target.pileId)
    if (!runtime) return 'REJECTED'
    return runtime.applyScenarioFault(target.gunId, fault)
  }
  async stopTarget(target: ScenarioTarget, cause: ScenarioStopCause): Promise<boolean> {
    const runtime = this.runtimes.get(target.pileId)
    if (!runtime) return false
    return runtime.stopScenarioTarget(target.gunId, cause)
  }
  readProgress(target: ScenarioTarget): ScenarioProgressSnapshot | undefined {
    return this.runtimes.get(target.pileId)?.scenarioProgress(target.gunId)
  }
  applyScenarioSnapshots(updates: readonly ScenarioSnapshotUpdate[]): boolean {
    const grouped = new Map<PileRuntime, ScenarioSnapshotUpdate[]>()
    for (const update of updates) {
      const runtime = this.runtimes.get(update.target.pileId)
      if (!runtime) return false
      const group = grouped.get(runtime) ?? []
      group.push(update)
      grouped.set(runtime, group)
    }
    for (const [runtime, group] of grouped) if (!runtime.canApplyScenarioSnapshots(group)) return false
    for (const [runtime, group] of grouped) runtime.commitScenarioSnapshots(group)
    return true
  }
}
