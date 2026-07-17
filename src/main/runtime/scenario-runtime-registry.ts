import type { PileRuntime } from './pile-runtime'
import type {
  FaultApplicationResult,
  ScenarioFault,
  ScenarioRuntimePort,
  ScenarioStopCause,
  ScenarioTarget,
} from './scenario-runner'

export class ScenarioRuntimeRegistry implements ScenarioRuntimePort {
  private readonly runtimes = new Map<string, PileRuntime>()

  register(runtime: PileRuntime): void { this.runtimes.set(runtime.options.pileCode, runtime) }
  unregister(runtime: PileRuntime): void {
    if (this.runtimes.get(runtime.options.pileCode) === runtime)
      this.runtimes.delete(runtime.options.pileCode)
  }
  async stopAll(): Promise<void> {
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
}
