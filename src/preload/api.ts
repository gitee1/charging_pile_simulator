import { IPC_OPERATION_CHANNELS, SNAPSHOT_EVENTS_CHANNEL } from '../main/ipc/channels'
import type { Operation, RequestOf, OperationResult } from '../shared/ipc-contract'

export type IpcInvoker = { invoke(channel: string, request: unknown): Promise<unknown>; on?(channel: string, listener: (...args: unknown[]) => void): void; removeListener?(channel: string, listener: (...args: unknown[]) => void): void }
type Method<O extends Operation> = (request: RequestOf<O>) => Promise<OperationResult<unknown>>
export type PreloadApi = { [O in Operation]: Method<O> } & { subscribe(request: RequestOf<'subscribe'>, callback?: (event: unknown) => void): Promise<OperationResult<unknown>> }

export function createPreloadApi(ipc: IpcInvoker): PreloadApi {
  const invoke = <O extends Operation>(operation: O, request: RequestOf<O>) => ipc.invoke(IPC_OPERATION_CHANNELS[operation], request) as Promise<OperationResult<unknown>>
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const subscribe = async (request: RequestOf<'subscribe'>, callback?: (event: unknown) => void) => {
    const result = await invoke('subscribe', request)
    if (callback && result.ok && typeof result.value === 'object' && result.value && 'subscriptionId' in result.value) {
      const id = String((result.value as { subscriptionId: string }).subscriptionId)
      const listener = (...args: unknown[]) => {
        const payload = args[1] as { subscriptionId?: string; snapshot?: unknown; log?: unknown } | undefined
        if (payload?.subscriptionId === id && (payload.snapshot !== undefined || payload.log !== undefined)) callback({ ...(payload.snapshot !== undefined ? { snapshot: payload.snapshot } : {}), ...(payload.log !== undefined ? { log: payload.log } : {}) })
      }
      listeners.set(id, listener); ipc.on?.(SNAPSHOT_EVENTS_CHANNEL, listener)
    }
    return result
  }
  const unsubscribe = async (request: RequestOf<'unsubscribe'>) => { const listener = listeners.get(request.subscriptionId); if (listener) { ipc.removeListener?.(SNAPSHOT_EVENTS_CHANNEL, listener); listeners.delete(request.subscriptionId) }; return invoke('unsubscribe', request) }
  return {
    bootstrap: (request) => invoke('bootstrap', request), getSnapshot: (request) => invoke('getSnapshot', request), subscribe, unsubscribe,
    setTwoWheelGear: (request) => invoke('setTwoWheelGear', request),
    pileList: (request) => invoke('pileList', request), pileGet: (request) => invoke('pileGet', request), pileCreate: (request) => invoke('pileCreate', request), pileCopy: (request) => invoke('pileCopy', request), pileUpdate: (request) => invoke('pileUpdate', request), pileDelete: (request) => invoke('pileDelete', request), pileReorder: (request) => invoke('pileReorder', request),
    configurationImportJson: (request) => invoke('configurationImportJson', request), configurationImportCsv: (request) => invoke('configurationImportCsv', request), configurationExport: (request) => invoke('configurationExport', request), batchStart: (request) => invoke('batchStart', request), batchStop: (request) => invoke('batchStop', request), pileDisconnect: (request) => invoke('pileDisconnect', request), pileRecover: (request) => invoke('pileRecover', request), pileRestart: (request) => invoke('pileRestart', request),
    take: (request) => invoke('take', request), return: (request) => invoke('return', request), plug: (request) => invoke('plug', request), unplug: (request) => invoke('unplug', request), startByCard: (request) => invoke('startByCard', request), startByVin: (request) => invoke('startByVin', request), localStart: (request) => invoke('localStart', request), localStop: (request) => invoke('localStop', request), emergencyStop: (request) => invoke('emergencyStop', request), reset: (request) => invoke('reset', request), deviceFault: (request) => invoke('deviceFault', request), clearFault: (request) => invoke('clearFault', request), bmsReady: (request) => invoke('bmsReady', request), bmsAbnormal: (request) => invoke('bmsAbnormal', request),
    scenarioList: (request) => invoke('scenarioList', request), scenarioSave: (request) => invoke('scenarioSave', request), scenarioLoad: (request) => invoke('scenarioLoad', request), scenarioDelete: (request) => invoke('scenarioDelete', request), scenarioApply: (request) => invoke('scenarioApply', request), pauseScenario: (request) => invoke('pauseScenario', request), resumeScenario: (request) => invoke('resumeScenario', request), nextStage: (request) => invoke('nextStage', request), injectFault: (request) => invoke('injectFault', request),
    billingPresetList: (request) => invoke('billingPresetList', request), billingPresetCreate: (request) => invoke('billingPresetCreate', request), billingPresetUpdate: (request) => invoke('billingPresetUpdate', request), billingPresetDelete: (request) => invoke('billingPresetDelete', request), billingPresetImport: (request) => invoke('billingPresetImport', request), effectiveBillingQuery: (request) => invoke('effectiveBillingQuery', request), platformQuery: (request) => invoke('platformQuery', request), orderList: (request) => invoke('orderList', request), orderQuery: (request) => invoke('orderQuery', request), manualResend: (request) => invoke('manualResend', request),
    logQuery: (request) => invoke('logQuery', request), retentionUpdate: (request) => invoke('retentionUpdate', request), retentionStatus: (request) => invoke('retentionStatus', request), testClockOffsetGet: (request) => invoke('testClockOffsetGet', request), testClockOffsetUpdate: (request) => invoke('testClockOffsetUpdate', request), testBundleExport: (request) => invoke('testBundleExport', request), approvedBundleExport: (request) => invoke('approvedBundleExport', request), logExport: (request) => invoke('logExport', request),
  } as PreloadApi
}
