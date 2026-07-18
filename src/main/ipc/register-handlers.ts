import { IPC_OPERATION_CHANNELS } from './channels'
import { errorResult, parseRequest, type Operation } from '../../shared/ipc-contract'

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, request: unknown) => unknown): void
  removeHandler(channel: string): void
}
export interface AppServicePort { [method: string]: ((request: unknown) => unknown) | undefined }

const OPERATION_HANDLER_NAMES = [
  'bootstrap','getSnapshot','subscribe','unsubscribe','pileList','pileGet','pileCreate','pileCopy','pileUpdate','pileDelete','configurationImportJson','configurationImportCsv','configurationExport','batchStart','batchStop','pileDisconnect','pileRecover','pileRestart','take','return','plug','unplug','startByCard','startByVin','localStop','emergencyStop','reset','deviceFault','clearFault','bmsReady','bmsAbnormal','scenarioList','scenarioSave','scenarioLoad','scenarioDelete','scenarioApply','pauseScenario','resumeScenario','nextStage','injectFault','billingPresetList','billingPresetCreate','billingPresetUpdate','billingPresetDelete','billingPresetImport','effectiveBillingQuery','platformQuery','orderQuery','manualResend','logQuery','retentionUpdate','retentionStatus','testClockOffsetGet','testClockOffsetUpdate','testBundleExport','approvedBundleExport','logExport',
] as const satisfies readonly Operation[]

const OPERATION_METHODS: Record<Operation, string> = {
  bootstrap: 'bootstrap', getSnapshot: 'getSnapshotOperation', subscribe: 'subscribeOperation', unsubscribe: 'unsubscribeOperation',
  pileList: 'pileList', pileGet: 'pileGet', pileCreate: 'pileCreate', pileCopy: 'pileCopy', pileUpdate: 'pileUpdate', pileDelete: 'pileDelete',
  configurationImportJson: 'configurationImportJson', configurationImportCsv: 'configurationImportCsv', configurationExport: 'exportConfiguration',
  batchStart: 'batchStart', batchStop: 'batchStop', pileDisconnect: 'pileDisconnect', pileRecover: 'pileRecover', pileRestart: 'pileRestart',
  take: 'takeGun', return: 'returnGun', plug: 'plugGun', unplug: 'unplug', startByCard: 'startByCard', startByVin: 'startByVin', localStop: 'localStop', emergencyStop: 'emergencyStop', reset: 'reset', deviceFault: 'deviceFault', clearFault: 'clearFault', bmsReady: 'bmsReady', bmsAbnormal: 'bmsAbnormal',
  scenarioList: 'scenarioList', scenarioSave: 'scenarioSave', scenarioLoad: 'scenarioLoad', scenarioDelete: 'scenarioDelete', scenarioApply: 'scenarioApply', pauseScenario: 'pauseScenario', resumeScenario: 'resumeScenario', nextStage: 'nextStage', injectFault: 'injectFault',
  billingPresetList: 'billingPresetList', billingPresetCreate: 'billingPresetCreate', billingPresetUpdate: 'billingPresetUpdate', billingPresetDelete: 'billingPresetDelete', billingPresetImport: 'billingPresetImport', effectiveBillingQuery: 'effectiveBillingQuery', platformQuery: 'platformQuery', orderQuery: 'orderQuery', manualResend: 'manualResend',
  logQuery: 'logQuery', retentionUpdate: 'retentionUpdate', retentionStatus: 'retentionStatus', testClockOffsetGet: 'testClockOffsetGet', testClockOffsetUpdate: 'testClockOffsetUpdate', testBundleExport: 'exportTestBundle', approvedBundleExport: 'exportApprovedBundle', logExport: 'exportLogs',
}

export function registerIpcHandlers(ipcMain: IpcMainLike, service: AppServicePort): () => void {
  const registered: string[] = []
  for (const operation of OPERATION_HANDLER_NAMES) {
    const channel = IPC_OPERATION_CHANNELS[operation]
    ipcMain.handle(channel, async (_event, input) => {
      const parsed = parseRequest(operation, input)
      if (!parsed.ok) return parsed
      try {
        const method = service[OPERATION_METHODS[operation]]
        if (typeof method !== 'function') throw new Error(`Missing AppService method: ${OPERATION_METHODS[operation]}`)
        return await method(parsed.value)
      }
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
