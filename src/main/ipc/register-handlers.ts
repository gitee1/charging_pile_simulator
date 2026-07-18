import { IPC_OPERATION_CHANNELS } from './channels'
import { errorResult, parseRequest, type Operation } from '../../shared/ipc-contract'

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, request: unknown) => unknown): void
  removeHandler(channel: string): void
}
export interface AppServicePort { execute(operation: Operation, request: unknown): Promise<unknown> }

const OPERATION_HANDLER_NAMES = [
  'bootstrap','getSnapshot','subscribe','unsubscribe','pileList','pileGet','pileCreate','pileCopy','pileUpdate','pileDelete','configurationImportJson','configurationImportCsv','configurationExport','batchStart','batchStop','pileDisconnect','pileRecover','pileRestart','take','return','plug','unplug','startByCard','startByVin','localStop','emergencyStop','reset','deviceFault','clearFault','bmsReady','bmsAbnormal','scenarioList','scenarioSave','scenarioLoad','scenarioDelete','scenarioApply','pauseScenario','resumeScenario','nextStage','injectFault','billingPresetList','billingPresetCreate','billingPresetUpdate','billingPresetDelete','billingPresetImport','effectiveBillingQuery','platformQuery','orderQuery','manualResend','logQuery','retentionUpdate','retentionStatus','testClockOffsetGet','testClockOffsetUpdate','testBundleExport','approvedBundleExport','logExport',
] as const satisfies readonly Operation[]

export function registerIpcHandlers(ipcMain: IpcMainLike, service: AppServicePort): () => void {
  const registered: string[] = []
  for (const operation of OPERATION_HANDLER_NAMES) {
    const channel = IPC_OPERATION_CHANNELS[operation]
    ipcMain.handle(channel, async (_event, input) => {
      const parsed = parseRequest(operation, input)
      if (!parsed.ok) return parsed
      try { return await service.execute(operation, parsed.value) }
      catch (error) {
        const source = error instanceof Error ? error : new Error(String(error))
        const code = typeof error === 'object' && error && 'code' in error && typeof error.code === 'string' ? error.code : 'OPERATION_FAILED'
        const details = typeof error === 'object' && error && 'details' in error ? (error as { details?: unknown }).details : undefined
        return errorResult(operation, code, '操作失败', { diagnostic: source.message, ...(details && typeof details === 'object' ? details : {}) })
      }
    })
    registered.push(channel)
  }
  return () => { for (const channel of registered) ipcMain.removeHandler(channel) }
}
