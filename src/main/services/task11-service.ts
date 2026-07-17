import { DefaultScenarioSeeder } from '../persistence/default-scenarios'
import { ExportService } from '../persistence/export-service'
import { JsonScenarioTemplateStore } from '../persistence/scenario-template-store'
import { SessionLog } from '../persistence/session-log'
import { ScenarioRuntimeRegistry } from '../runtime/scenario-runtime-registry'
import { ScenarioRunner, type ScenarioRunnerOptions } from '../runtime/scenario-runner'
import { PileRuntime, type PileRuntimeOptions } from '../runtime/pile-runtime'

export interface Task11ServicesOptions { readonly dataRoot: string }

export async function createTask11Services(options: Task11ServicesOptions) {
  const scenarioStore = new JsonScenarioTemplateStore(options.dataRoot)
  await new DefaultScenarioSeeder(options.dataRoot, scenarioStore).seed()
  const sessionLog = await SessionLog.open({ dataRoot: options.dataRoot })
  const runtimePort = new ScenarioRuntimeRegistry()
  const runners = new Set<ScenarioRunner>()
  const createScenarioRunner = (runnerOptions: Omit<ScenarioRunnerOptions, 'runtimePort' | 'eventLog'>) => {
    const runner = new ScenarioRunner({ ...runnerOptions, runtimePort, eventLog: sessionLog })
    runners.add(runner)
    return runner
  }
  const createPileRuntime = (runtimeOptions: PileRuntimeOptions & { readonly scenarioController: ScenarioRunner }) => {
    const runtime = new PileRuntime({
      ...runtimeOptions,
      frameLog: sessionLog,
      eventLog: sessionLog,
      onStarted: (started) => {
        runtimeOptions.onStarted?.(started)
        runtimePort.register(started)
      },
      onStopped: (stopped) => {
        runtimePort.unregister(stopped)
        runtimeOptions.onStopped?.(stopped)
      },
    })
    runtimePort.register(runtime)
    return runtime
  }
  return {
    scenarioStore,
    sessionLog,
    exportService: new ExportService(sessionLog),
    runtimePort,
    createScenarioRunner,
    createPileRuntime,
    close: async () => {
      const failures: unknown[] = []
      const runnerResults = await Promise.allSettled([...runners].map((runner) => runner.close()))
      failures.push(...runnerResults
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(({ reason }) => reason))
      runners.clear()
      try { await runtimePort.stopAll() } catch (error) { failures.push(error) }
      try { await sessionLog.close() } catch (error) { failures.push(error) }
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'Task 11 services failed to close cleanly')
    },
  }
}
