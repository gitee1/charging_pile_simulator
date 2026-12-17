import type { Operation } from '../../shared/ipc-contract'

const operations = [
  'bootstrap', 'getSnapshot', 'subscribe', 'unsubscribe', 'pileList', 'pileGet', 'pileCreate', 'pileCopy', 'pileUpdate', 'pileDelete', 'pileReorder', 'configurationImportJson', 'configurationImportCsv', 'configurationExport', 'batchStart', 'batchStop', 'pileDisconnect', 'pileRecover', 'pileRestart', 'take', 'return', 'plug', 'unplug', 'startByCard', 'startByVin', 'localStart', 'localStop', 'emergencyStop', 'reset', 'deviceFault', 'clearFault', 'bmsReady', 'bmsAbnormal', 'scenarioList', 'scenarioSave', 'scenarioLoad', 'scenarioDelete', 'scenarioApply', 'pauseScenario', 'resumeScenario', 'nextStage', 'injectFault', 'billingPresetList', 'billingPresetCreate', 'billingPresetUpdate', 'billingPresetDelete', 'billingPresetImport', 'effectiveBillingQuery', 'platformQuery', 'orderList', 'orderQuery', 'manualResend', 'logQuery', 'retentionUpdate', 'retentionStatus', 'testClockOffsetGet', 'testClockOffsetUpdate', 'testBundleExport', 'approvedBundleExport', 'logExport',
  'setTwoWheelGear',
] as const satisfies readonly Operation[]

export const IPC_OPERATION_CHANNELS = Object.freeze(Object.fromEntries(operations.map((operation) => [operation, `ykc:v1:${operation.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`])) as Record<Operation, string>)
export type IpcChannelConstants = { readonly [K in Operation as Uppercase<K>]: string }
export const IPC_CHANNELS = Object.freeze(Object.fromEntries(operations.map((operation) => [operation.toUpperCase(), IPC_OPERATION_CHANNELS[operation]])) as IpcChannelConstants)
export const SNAPSHOT_EVENTS_CHANNEL = 'ykc:v1:subscribe-events'
export type IpcChannel = (typeof IPC_OPERATION_CHANNELS)[Operation]
