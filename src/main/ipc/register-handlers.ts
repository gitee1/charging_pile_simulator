import { IPC_OPERATION_CHANNELS, SNAPSHOT_EVENTS_CHANNEL } from './channels'
import { errorResult, parseRequest, type Operation } from '../../shared/ipc-contract'

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, request: unknown) => unknown): void
  removeHandler(channel: string): void
}
type Sender = { send(channel: string, payload: unknown): void; isDestroyed?(): boolean; once?(event: string, listener: () => void): void; removeListener?(event: string, listener: () => void): void }
type ServiceMethod = (request: unknown) => unknown | Promise<unknown>
export interface AppServicePort {
  bootstrap: ServiceMethod; getSnapshotOperation: ServiceMethod; subscribeOperation: ServiceMethod; unsubscribeOperation: ServiceMethod
  subscribe?: (id: string, observer: (event: unknown) => unknown) => void; unsubscribe?: (id: string) => void
  pileList: ServiceMethod; pileGet: ServiceMethod; pileCreate: ServiceMethod; pileCopy: ServiceMethod; pileUpdate: ServiceMethod; pileDelete: ServiceMethod; pileReorder: ServiceMethod
  configurationImportJson: ServiceMethod; configurationImportCsv: ServiceMethod; exportConfiguration: ServiceMethod
  batchStart: ServiceMethod; batchStop: ServiceMethod; pileDisconnect: ServiceMethod; pileRecover: ServiceMethod; pileRestart: ServiceMethod
  takeGun: ServiceMethod; returnGun: ServiceMethod; plugGun: ServiceMethod; unplug: ServiceMethod; startByCard: ServiceMethod; startByVin: ServiceMethod; localStart?: ServiceMethod; localStop: ServiceMethod; emergencyStop: ServiceMethod; reset: ServiceMethod; deviceFault: ServiceMethod; clearFault: ServiceMethod; bmsReady: ServiceMethod; bmsAbnormal: ServiceMethod
  setTwoWheelGear?: ServiceMethod
  scenarioList: ServiceMethod; scenarioSave: ServiceMethod; scenarioLoad: ServiceMethod; scenarioDelete: ServiceMethod; scenarioApply: ServiceMethod; pauseScenario: ServiceMethod; resumeScenario: ServiceMethod; nextStage: ServiceMethod; injectFault: ServiceMethod
  billingPresetList: ServiceMethod; billingPresetCreate: ServiceMethod; billingPresetUpdate: ServiceMethod; billingPresetDelete: ServiceMethod; billingPresetImport: ServiceMethod; effectiveBillingQuery: ServiceMethod; platformQuery: ServiceMethod; orderList: ServiceMethod; orderQuery: ServiceMethod; manualResend: ServiceMethod
  logQuery: ServiceMethod; retentionUpdate: ServiceMethod; retentionStatus: ServiceMethod; testClockOffsetGet: ServiceMethod; testClockOffsetUpdate: ServiceMethod; exportTestBundle: ServiceMethod; exportApprovedBundle: ServiceMethod; exportLogs: ServiceMethod
}

type FixedHandler = (service: AppServicePort, input: unknown) => Promise<unknown>
const invoke = async (operation: Operation, method: ServiceMethod, input: unknown): Promise<unknown> => {
  const parsed = parseRequest(operation, input)
  if (!parsed.ok) return parsed
  try { return await method(parsed.value) }
  catch (error) {
    const source = error instanceof Error ? error : new Error(String(error))
    const objectError = typeof error === 'object' && error ? error as { code?: unknown; details?: unknown } : undefined
    const code = typeof objectError?.code === 'string' ? objectError.code : 'INTERNAL_ERROR'
    return errorResult(operation, code, '操作失败', { diagnostic: source.message, ...(objectError?.details && typeof objectError.details === 'object' ? objectError.details : {}) })
  }
}
const unavailable = (operation: Operation): ServiceMethod => async () => { throw new Error(`Operation ${operation} is not available`) }
const FIXED_HANDLERS: Record<Operation, FixedHandler> = {
  bootstrap: (s, i) => invoke('bootstrap', s.bootstrap, i), getSnapshot: (s, i) => invoke('getSnapshot', s.getSnapshotOperation, i), subscribe: (s, i) => invoke('subscribe', s.subscribeOperation, i), unsubscribe: (s, i) => invoke('unsubscribe', s.unsubscribeOperation, i),
  pileList: (s, i) => invoke('pileList', s.pileList, i), pileGet: (s, i) => invoke('pileGet', s.pileGet, i), pileCreate: (s, i) => invoke('pileCreate', s.pileCreate, i), pileCopy: (s, i) => invoke('pileCopy', s.pileCopy, i), pileUpdate: (s, i) => invoke('pileUpdate', s.pileUpdate, i), pileDelete: (s, i) => invoke('pileDelete', s.pileDelete, i), pileReorder: (s, i) => invoke('pileReorder', s.pileReorder, i),
  configurationImportJson: (s, i) => invoke('configurationImportJson', s.configurationImportJson, i), configurationImportCsv: (s, i) => invoke('configurationImportCsv', s.configurationImportCsv, i), configurationExport: (s, i) => invoke('configurationExport', s.exportConfiguration, i),
  batchStart: (s, i) => invoke('batchStart', s.batchStart, i), batchStop: (s, i) => invoke('batchStop', s.batchStop, i), pileDisconnect: (s, i) => invoke('pileDisconnect', s.pileDisconnect, i), pileRecover: (s, i) => invoke('pileRecover', s.pileRecover, i), pileRestart: (s, i) => invoke('pileRestart', s.pileRestart, i),
  take: (s, i) => invoke('take', s.takeGun, i), return: (s, i) => invoke('return', s.returnGun, i), plug: (s, i) => invoke('plug', s.plugGun, i), unplug: (s, i) => invoke('unplug', s.unplug, i), startByCard: (s, i) => invoke('startByCard', s.startByCard, i), startByVin: (s, i) => invoke('startByVin', s.startByVin, i), localStart: (s, i) => invoke('localStart', s.localStart ?? unavailable('localStart'), i), localStop: (s, i) => invoke('localStop', s.localStop, i), emergencyStop: (s, i) => invoke('emergencyStop', s.emergencyStop, i), reset: (s, i) => invoke('reset', s.reset, i), deviceFault: (s, i) => invoke('deviceFault', s.deviceFault, i), clearFault: (s, i) => invoke('clearFault', s.clearFault, i), bmsReady: (s, i) => invoke('bmsReady', s.bmsReady, i), bmsAbnormal: (s, i) => invoke('bmsAbnormal', s.bmsAbnormal, i),
  setTwoWheelGear: (s, i) => invoke('setTwoWheelGear', s.setTwoWheelGear ?? unavailable('setTwoWheelGear'), i),
  scenarioList: (s, i) => invoke('scenarioList', s.scenarioList, i), scenarioSave: (s, i) => invoke('scenarioSave', s.scenarioSave, i), scenarioLoad: (s, i) => invoke('scenarioLoad', s.scenarioLoad, i), scenarioDelete: (s, i) => invoke('scenarioDelete', s.scenarioDelete, i), scenarioApply: (s, i) => invoke('scenarioApply', s.scenarioApply, i), pauseScenario: (s, i) => invoke('pauseScenario', s.pauseScenario, i), resumeScenario: (s, i) => invoke('resumeScenario', s.resumeScenario, i), nextStage: (s, i) => invoke('nextStage', s.nextStage, i), injectFault: (s, i) => invoke('injectFault', s.injectFault, i),
  billingPresetList: (s, i) => invoke('billingPresetList', s.billingPresetList, i), billingPresetCreate: (s, i) => invoke('billingPresetCreate', s.billingPresetCreate, i), billingPresetUpdate: (s, i) => invoke('billingPresetUpdate', s.billingPresetUpdate, i), billingPresetDelete: (s, i) => invoke('billingPresetDelete', s.billingPresetDelete, i), billingPresetImport: (s, i) => invoke('billingPresetImport', s.billingPresetImport, i), effectiveBillingQuery: (s, i) => invoke('effectiveBillingQuery', s.effectiveBillingQuery, i), platformQuery: (s, i) => invoke('platformQuery', s.platformQuery, i), orderList: (s, i) => invoke('orderList', s.orderList, i), orderQuery: (s, i) => invoke('orderQuery', s.orderQuery, i), manualResend: (s, i) => invoke('manualResend', s.manualResend, i),
  logQuery: (s, i) => invoke('logQuery', s.logQuery, i), retentionUpdate: (s, i) => invoke('retentionUpdate', s.retentionUpdate, i), retentionStatus: (s, i) => invoke('retentionStatus', s.retentionStatus, i), testClockOffsetGet: (s, i) => invoke('testClockOffsetGet', s.testClockOffsetGet, i), testClockOffsetUpdate: (s, i) => invoke('testClockOffsetUpdate', s.testClockOffsetUpdate, i), testBundleExport: (s, i) => invoke('testBundleExport', s.exportTestBundle, i), approvedBundleExport: (s, i) => invoke('approvedBundleExport', s.exportApprovedBundle, i), logExport: (s, i) => invoke('logExport', s.exportLogs, i),
}

export function registerIpcHandlers(ipcMain: IpcMainLike, service: AppServicePort): () => void {
  const boundService = new Proxy(service, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const registered: string[] = []
  const activeSubscriptions = new Set<string>()
  const subscriptionSenders = new Map<string, { sender?: Sender; destroyed: () => void }>()
  const removeSubscription = (id: string) => { if (!activeSubscriptions.delete(id)) return; const binding = subscriptionSenders.get(id); binding?.sender?.removeListener?.('destroyed', binding.destroyed); subscriptionSenders.delete(id); service.unsubscribe?.(id) }
  for (const [operation, handler] of Object.entries(FIXED_HANDLERS) as [Operation, FixedHandler][]) {
    const channel = IPC_OPERATION_CHANNELS[operation]
    ipcMain.handle(channel, async (event, input) => {
      const result = await handler(boundService, input)
      if (operation === 'subscribe' && result && typeof result === 'object' && 'ok' in result && result.ok && 'value' in result && result.value && typeof result.value === 'object' && 'subscriptionId' in result.value) {
        const id = String((result.value as { subscriptionId: string }).subscriptionId)
        activeSubscriptions.add(id)
        const sender = (event as { sender?: Sender }).sender
        const destroyed = () => removeSubscription(id)
        subscriptionSenders.set(id, { sender, destroyed }); sender?.once?.('destroyed', destroyed)
        if (sender?.isDestroyed?.()) removeSubscription(id)
        else service.subscribe?.(id, (event) => {
          if (!activeSubscriptions.has(id) || sender?.isDestroyed?.()) { removeSubscription(id); return }
          const payload = event && typeof event === 'object' && ('snapshot' in event || 'log' in event) ? event as Record<string, unknown> : { snapshot: event }
          try { sender?.send(SNAPSHOT_EVENTS_CHANNEL, { subscriptionId: id, ...payload }) } catch { removeSubscription(id) }
        })
      }
      if (operation === 'unsubscribe' && input && typeof input === 'object' && 'subscriptionId' in input) removeSubscription(String((input as { subscriptionId: string }).subscriptionId))
      return result
    })
    registered.push(channel)
  }
  return () => { for (const id of [...activeSubscriptions]) removeSubscription(id); for (const channel of registered) ipcMain.removeHandler(channel) }
}
