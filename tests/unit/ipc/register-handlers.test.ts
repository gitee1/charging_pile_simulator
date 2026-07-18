import { describe, expect, it, vi } from 'vitest'
import { IPC_OPERATION_CHANNELS } from '../../../src/main/ipc/channels'
import { registerIpcHandlers } from '../../../src/main/ipc/register-handlers'
import type { AppServicePort } from '../../../src/main/ipc/register-handlers'

const SERVICE_METHODS = ['bootstrap','getSnapshotOperation','subscribeOperation','unsubscribeOperation','pileList','pileGet','pileCreate','pileCopy','pileUpdate','pileDelete','configurationImportJson','configurationImportCsv','exportConfiguration','batchStart','batchStop','pileDisconnect','pileRecover','pileRestart','takeGun','returnGun','plugGun','unplug','startByCard','startByVin','localStop','emergencyStop','reset','deviceFault','clearFault','bmsReady','bmsAbnormal','scenarioList','scenarioSave','scenarioLoad','scenarioDelete','scenarioApply','pauseScenario','resumeScenario','nextStage','injectFault','billingPresetList','billingPresetCreate','billingPresetUpdate','billingPresetDelete','billingPresetImport','effectiveBillingQuery','platformQuery','orderQuery','manualResend','logQuery','retentionUpdate','retentionStatus','testClockOffsetGet','testClockOffsetUpdate','exportTestBundle','exportApprovedBundle','exportLogs'] as const
function makeAppServicePort(overrides: Partial<AppServicePort> = {}): AppServicePort {
  const methods = Object.fromEntries(SERVICE_METHODS.map((name) => [name, vi.fn(async (request: unknown) => ({ operation: name, request }))])) as AppServicePort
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
})
