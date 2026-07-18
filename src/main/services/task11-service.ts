import { DefaultScenarioSeeder } from '../persistence/default-scenarios'
import { ExportService } from '../persistence/export-service'
import { JsonScenarioTemplateStore } from '../persistence/scenario-template-store'
import { SessionLog } from '../persistence/session-log'
import { ScenarioRuntimeRegistry } from '../runtime/scenario-runtime-registry'
import { ScenarioRunner, type ScenarioRunnerOptions } from '../runtime/scenario-runner'
import { PileRuntime, type PileRuntimeOptions } from '../runtime/pile-runtime'
import type { RuntimeManager } from '../runtime/runtime-manager'

export interface Task11ServicesOptions { readonly dataRoot: string; readonly runtimeManager?: RuntimeManager }

export async function createTask11Services(options: Task11ServicesOptions) {
  const scenarioStore = new JsonScenarioTemplateStore(options.dataRoot)
  await new DefaultScenarioSeeder(options.dataRoot, scenarioStore).seed()
  const sessionLog = await SessionLog.open({ dataRoot: options.dataRoot })
  const runtimePort = new ScenarioRuntimeRegistry()
  const runners = new Set<ScenarioRunner>()
  const rollbackFlights = new Set<Promise<void>>()
  let closing = false
  const createScenarioRunner = (runnerOptions: Omit<ScenarioRunnerOptions, 'runtimePort' | 'eventLog'>) => {
    if (closing) throw new Error('Task 11 services are closing')
    const runner = new ScenarioRunner({ ...runnerOptions, runtimePort, eventLog: sessionLog })
    runners.add(runner)
    return runner
  }
  const createPileRuntime = (runtimeOptions: PileRuntimeOptions & { readonly scenarioController: ScenarioRunner }) => {
    if (closing) throw new Error('Task 11 services are closing')
    const runtime = new PileRuntime({
      ...runtimeOptions,
      frameLog: sessionLog,
      eventLog: sessionLog,
      onStarted: (started) => {
        if (closing) throw new Error('Task 11 services are closing')
        runtimePort.register(started)
        runtimeOptions.onStarted?.(started)
      },
      onStopped: (stopped) => {
        runtimePort.unregister(stopped)
        runtimeOptions.onStopped?.(stopped)
      },
    })
    try {
      runtimePort.register(runtime)
    } catch (error) {
      const rollback = runtime.stop()
      rollbackFlights.add(rollback)
      void rollback.catch(() => undefined)
      throw error
    }
    return runtime
  }
  return {
    scenarioStore,
    sessionLog,
    exportService: new ExportService(sessionLog),
    runtimeManager: options.runtimeManager,
    runtimePort,
    createScenarioRunner,
    createPileRuntime,
    close: async () => {
      closing = true
      const failures: unknown[] = []
      try { await runtimePort.stopAll() } catch (error) { failures.push(error) }
      const rollbackResults = await Promise.allSettled(rollbackFlights)
      failures.push(...rollbackResults
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(({ reason }) => reason))
      rollbackFlights.clear()
      const runnerResults = await Promise.allSettled([...runners].map((runner) => runner.close()))
      failures.push(...runnerResults
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(({ reason }) => reason))
      runners.clear()
      try { await sessionLog.close() } catch (error) { failures.push(error) }
      if (options.runtimeManager) {
        try { await options.runtimeManager.stopAll() } catch (error) { failures.push(error) }
      }
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'Task 11 services failed to close cleanly')
    },
  }
}
