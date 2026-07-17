import { DefaultScenarioSeeder } from '../persistence/default-scenarios'
import { ExportService } from '../persistence/export-service'
import { JsonScenarioTemplateStore } from '../persistence/scenario-template-store'
import { SessionLog } from '../persistence/session-log'
import { ScenarioRuntimeRegistry } from '../runtime/scenario-runtime-registry'
import { ScenarioRunner, type ScenarioRunnerOptions } from '../runtime/scenario-runner'

export interface Task11ServicesOptions { readonly dataRoot: string }

export async function createTask11Services(options: Task11ServicesOptions) {
  const scenarioStore = new JsonScenarioTemplateStore(options.dataRoot)
  await new DefaultScenarioSeeder(options.dataRoot, scenarioStore).seed()
  const sessionLog = await SessionLog.open({ dataRoot: options.dataRoot })
  const runtimePort = new ScenarioRuntimeRegistry()
  return {
    scenarioStore,
    sessionLog,
    exportService: new ExportService(sessionLog),
    runtimePort,
    createScenarioRunner: (runnerOptions: Omit<ScenarioRunnerOptions, 'runtimePort' | 'eventLog'>) =>
      new ScenarioRunner({ ...runnerOptions, runtimePort, eventLog: sessionLog }),
    close: async () => {
      await runtimePort.stopAll()
      await sessionLog.close()
    },
  }
}
