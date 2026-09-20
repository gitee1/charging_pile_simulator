import { describe, expect, it, vi } from 'vitest'
import { IPC_OPERATION_CHANNELS } from '../../../src/main/ipc/channels'
import { SNAPSHOT_EVENTS_CHANNEL } from '../../../src/main/ipc/channels'
import { registerIpcHandlers } from '../../../src/main/ipc/register-handlers'
import type { AppServicePort } from '../../../src/main/ipc/register-handlers'

const defaultMethod = (name: string) => vi.fn(async (request: unknown) => ({ operation: name, request }))
function makeAppServicePort(overrides: Partial<AppServicePort> = {}): AppServicePort {
  const methods: AppServicePort = {
    bootstrap: defaultMethod('bootstrap'), getSnapshotOperation: defaultMethod('getSnapshotOperation'), subscribeOperation: defaultMethod('subscribeOperation'), unsubscribeOperation: defaultMethod('unsubscribeOperation'),
    pileList: defaultMethod('pileList'), pileGet: defaultMethod('pileGet'), pileCreate: defaultMethod('pileCreate'), pileCopy: defaultMethod('pileCopy'), pileUpdate: defaultMethod('pileUpdate'), pileDelete: defaultMethod('pileDelete'), pileReorder: defaultMethod('pileReorder'),
    configurationImportJson: defaultMethod('configurationImportJson'), configurationImportCsv: defaultMethod('configurationImportCsv'), exportConfiguration: defaultMethod('exportConfiguration'), batchStart: defaultMethod('batchStart'), batchStop: defaultMethod('batchStop'), pileDisconnect: defaultMethod('pileDisconnect'), pileRecover: defaultMethod('pileRecover'), pileRestart: defaultMethod('pileRestart'),
    takeGun: defaultMethod('takeGun'), returnGun: defaultMethod('returnGun'), plugGun: defaultMethod('plugGun'), unplug: defaultMethod('unplug'), startByCard: defaultMethod('startByCard'), startByVin: defaultMethod('startByVin'), localStop: defaultMethod('localStop'), emergencyStop: defaultMethod('emergencyStop'), reset: defaultMethod('reset'), deviceFault: defaultMethod('deviceFault'), clearFault: defaultMethod('clearFault'), bmsReady: defaultMethod('bmsReady'), bmsAbnormal: defaultMethod('bmsAbnormal'),
    scenarioList: defaultMethod('scenarioList'), scenarioSave: defaultMethod('scenarioSave'), scenarioLoad: defaultMethod('scenarioLoad'), scenarioDelete: defaultMethod('scenarioDelete'), scenarioApply: defaultMethod('scenarioApply'), pauseScenario: defaultMethod('pauseScenario'), resumeScenario: defaultMethod('resumeScenario'), nextStage: defaultMethod('nextStage'), injectFault: defaultMethod('injectFault'),
    billingPresetList: defaultMethod('billingPresetList'), billingPresetCreate: defaultMethod('billingPresetCreate'), billingPresetUpdate: defaultMethod('billingPresetUpdate'), billingPresetDelete: defaultMethod('billingPresetDelete'), billingPresetImport: defaultMethod('billingPresetImport'), effectiveBillingQuery: defaultMethod('effectiveBillingQuery'), platformQuery: defaultMethod('platformQuery'), orderList: defaultMethod('orderList'), orderQuery: defaultMethod('orderQuery'), manualResend: defaultMethod('manualResend'),
    logQuery: defaultMethod('logQuery'), retentionUpdate: defaultMethod('retentionUpdate'), retentionStatus: defaultMethod('retentionStatus'), testClockOffsetGet: defaultMethod('testClockOffsetGet'), testClockOffsetUpdate: defaultMethod('testClockOffsetUpdate'), exportTestBundle: defaultMethod('exportTestBundle'), exportApprovedBundle: defaultMethod('exportApprovedBundle'), exportLogs: defaultMethod('exportLogs'),
  }
  return { ...methods, ...overrides }
}

describe('registerIpcHandlers', () => {
  it('registers every contract operation and validates before service execution', async () => {
    const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>()
    const ipcMain = { handle: vi.fn((channel: string, fn: (event: unknown, request: unknown) => Promise<unknown>) => handlers.set(channel, fn)), removeHandler: vi.fn((channel: string) => handlers.delete(channel)) }
    const service = makeAppServicePort({ takeGun: vi.fn(async (request: unknown) => ({ contractVersion: 'v1', operation: 'take', ok: true, value: request })) })
    const dispose = registerIpcHandlers(ipcMain, service)
    expect(handlers.size).toBe(Object.keys(IPC_OPERATION_CHANNELS).length)
    await handlers.get(IPC_OPERATION_CHANNELS.take)?.({}, { pileId: 'bad', gunId: '01' })
    await handlers.get(IPC_OPERATION_CHANNELS.take)?.({}, { pileId: '12345678901234', gunId: '01' })
    expect(service.takeGun).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01' })
    const count = handlers.size
    dispose()
    expect(ipcMain.removeHandler).toHaveBeenCalledTimes(count)
  })

  it('maps thrown domain errors to stable Chinese code and diagnostic detail', async () => {
    const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>()
    const ipcMain = { handle: (channel: string, fn: (event: unknown, request: unknown) => Promise<unknown>) => handlers.set(channel, fn), removeHandler: vi.fn() }
    const service = makeAppServicePort({ takeGun: vi.fn(async () => { throw Object.assign(new Error('枪口状态不允许'), { code: 'GUN_STATE_INVALID', details: { state: 'idle' } }) }) })
    registerIpcHandlers(ipcMain, service)
    const result = await handlers.get(IPC_OPERATION_CHANNELS.take)?.({}, { pileId: '12345678901234', gunId: '01' }) as { ok: boolean; error?: { code: string; message: string; details?: unknown } }
    expect(result).toMatchObject({ ok: false, error: { code: 'GUN_STATE_INVALID', message: '操作失败', details: { diagnostic: '枪口状态不允许', state: 'idle' } } })
  })

  it('preserves the AppService receiver for named instance methods', async () => {
    const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>()
    const ipcMain = { handle: (channel: string, fn: (event: unknown, request: unknown) => Promise<unknown>) => handlers.set(channel, fn), removeHandler: vi.fn() }
    const service = makeAppServicePort() as AppServicePort & { marker: string }
    service.marker = 'bound-service'
    service.takeGun = async function (request: unknown) { return { contractVersion: 'v1', operation: 'take', ok: true, value: { request, marker: this.marker } } }
    registerIpcHandlers(ipcMain, service)
    const result = await handlers.get(IPC_OPERATION_CHANNELS.take)?.({}, { pileId: '12345678901234', gunId: '01' })
    expect(result).toMatchObject({ ok: true, value: { marker: 'bound-service' } })
  })

  it('dispatches every channel to its fixed named service method without execute funnel', async () => {
    const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>()
    const ipcMain = { handle: (channel: string, fn: (event: unknown, request: unknown) => Promise<unknown>) => handlers.set(channel, fn), removeHandler: vi.fn() }
    const service: Record<string, unknown> = { execute: vi.fn() }
    for (const operation of Object.keys(IPC_OPERATION_CHANNELS)) {
      service[operation] = vi.fn(async (request: unknown) => ({ operation, request }))
    }
    const dispose = registerIpcHandlers(ipcMain, service as never)
    for (const [operation, channel] of Object.entries(IPC_OPERATION_CHANNELS)) {
      const request = operation === 'take' ? { pileId: '12345678901234', gunId: '01' } : operation === 'bootstrap' || operation === 'getSnapshot' ? {} : undefined
      if (request === undefined) continue
      await handlers.get(channel)?.({}, request)
    }
    expect(service.execute).not.toHaveBeenCalled()
    dispose()
  })

  it('relays subscribed snapshots to the renderer sender and unregisters on unsubscribe', async () => {
    const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>()
    const sender = { send: vi.fn() }; let observer: ((snapshot: unknown) => unknown) | undefined
    const service = makeAppServicePort({ subscribeOperation: vi.fn(async () => ({ contractVersion: 'v1', operation: 'subscribe', ok: true, value: { subscriptionId: 'sub-1' } })), subscribe: vi.fn((_id, cb) => { observer = cb }), unsubscribe: vi.fn() })
    registerIpcHandlers({ handle: (_channel, fn) => handlers.set(_channel, async (event, request) => fn(event, request) as Promise<unknown>), removeHandler: vi.fn() }, service)
    await handlers.get(IPC_OPERATION_CHANNELS.subscribe)?.({ sender }, {})
    observer?.({ revision: 2, piles: [] })
    expect(sender.send).toHaveBeenCalledWith(SNAPSHOT_EVENTS_CHANNEL, { subscriptionId: 'sub-1', snapshot: { revision: 2, piles: [] } })
    await handlers.get(IPC_OPERATION_CHANNELS.unsubscribe)?.({}, { subscriptionId: 'sub-1' })
    expect(service.unsubscribe).toHaveBeenCalledWith('sub-1')
  })

  it('disposes active subscriptions before removing handlers', async () => {
    const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>(); const sender = { send: vi.fn() }; let observer: ((snapshot: unknown) => unknown) | undefined
    const service = makeAppServicePort({ subscribeOperation: vi.fn(async () => ({ contractVersion: 'v1', operation: 'subscribe', ok: true, value: { subscriptionId: 'sub-dispose' } })), subscribe: vi.fn((_id, cb) => { observer = cb }), unsubscribe: vi.fn() })
    const dispose = registerIpcHandlers({ handle: (channel, fn) => handlers.set(channel, async (event, request) => fn(event, request) as Promise<unknown>), removeHandler: vi.fn() }, service)
    await handlers.get(IPC_OPERATION_CHANNELS.subscribe)?.({ sender }, {})
    dispose(); expect(service.unsubscribe).toHaveBeenCalledWith('sub-dispose')
    observer?.({ revision: 4, piles: [] }); expect(sender.send).not.toHaveBeenCalled()
  })

  it('unsubscribes when the renderer sender is destroyed and never sends again', async () => {
    const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>(); let observer: ((snapshot: unknown) => unknown) | undefined; let destroyed: (() => void) | undefined
    const sender = { send: vi.fn(), isDestroyed: vi.fn(() => false), once: vi.fn((_event: string, listener: () => void) => { destroyed = listener }) }
    const service = makeAppServicePort({ subscribeOperation: vi.fn(async () => ({ contractVersion: 'v1', operation: 'subscribe', ok: true, value: { subscriptionId: 'sub-window' } })), subscribe: vi.fn((_id, cb) => { observer = cb }), unsubscribe: vi.fn() })
    registerIpcHandlers({ handle: (channel, fn) => handlers.set(channel, async (event, request) => fn(event, request) as Promise<unknown>), removeHandler: vi.fn() }, service)
    await handlers.get(IPC_OPERATION_CHANNELS.subscribe)?.({ sender }, {}); destroyed?.(); observer?.({ revision: 5, piles: [] })
    expect(service.unsubscribe).toHaveBeenCalledWith('sub-window'); expect(sender.send).not.toHaveBeenCalled()
  })
})
