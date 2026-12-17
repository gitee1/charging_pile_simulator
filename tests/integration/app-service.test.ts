import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createDefaultPileConfig } from '../../src/core/domain/models'
import { AppService } from '../../src/main/services/app-service'
import { ToolSettingsRepository } from '../../src/main/persistence/tool-settings-repository'
import { DesktopRuntimeComposition } from '../../src/main/services/desktop-runtime-composition'
import { createPilesStore } from '../../src/renderer/src/stores/piles'
import { FakePlatform } from './fake-platform'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true }))))
const root = async () => { const value = await mkdtemp(path.join(tmpdir(), 'ykc-app-service-')); roots.push(value); return value }
const pile = (pileCode: string) => ({ pileCode, ...createDefaultPileConfig('DC') })
const valueOf = (result: unknown) => (result as { value?: unknown }).value

describe('AppService', () => {
  it('publishes a higher configuration snapshot after built-in pile mutations', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    await app.ready
    const before = app.getSnapshot().revision
    await app.execute('pileCreate', { config: pile('00000000000009') })
    expect(app.getSnapshot()).toMatchObject({ revision: before + 1, piles: { piles: [expect.objectContaining({ pileCode: '00000000000009' })] } })
    await app.execute('pileDelete', { pileId: '00000000000009' })
    expect(app.getSnapshot()).toMatchObject({ revision: before + 2, piles: { piles: [] } })
    await app.close()
  })

  it('refreshes renderer piles through the real AppService operation and snapshot chain', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    const store = createPilesStore({ pileCreate: (request: never) => app.execute('pileCreate', request), getSnapshot: () => app.execute('getSnapshot', {}) } as never)
    await store.createPile(pile('00000000000007'))
    expect(store.revision).toBeGreaterThan(0)
    expect(store.piles.map(({ pileCode }) => pileCode)).toEqual(['00000000000007'])
    await app.close()
  })

  it('imports, reorders, starts and stops eleven piles through the desktop service', async () => {
    const dataRoot = await root()
    const platform = new FakePlatform()
    const composition = new DesktopRuntimeComposition({ dataRoot })
    const port = await platform.listen()
    const piles = Array.from({ length: 11 }, (_, index) => ({
      ...createDefaultPileConfig(index % 2 === 0 ? 'AC' : 'DC'),
      pileCode: String(index + 1).padStart(14, '0'),
      host: '127.0.0.1',
      port,
      gunCount: 1,
    }))
    const app = new AppService({
      dataRoot,
      operationPorts: composition.operationPorts,
      snapshotSource: () => composition.snapshot(),
      approvedFilePort: {
        requestContent: async () => ({ content: JSON.stringify({ schemaVersion: 1, piles, scenarios: [], rateSettings: [] }) }),
        requestDestination: async () => null,
      },
    })
    try {
      expect(await app.execute('configurationImportJson', { kind: 'configuration', format: 'json' })).toMatchObject({ ok: true })
      const pileIds = piles.map(({ pileCode }) => pileCode).reverse()
      expect(await app.execute('pileReorder', { pileIds })).toMatchObject({ ok: true, value: pileIds.map((pileCode) => ({ pileCode })) })
      expect(await app.execute('batchStart', { pileIds })).toMatchObject({ ok: true, value: { started: pileIds } })
      await vi.waitFor(async () => {
        expect((await composition.snapshot()).piles).toMatchObject(pileIds.map((pileCode) => ({
          pileCode, status: 'RUNNING', connected: true, loggedIn: true,
        })))
      }, { timeout: 2_000 })
      expect(await app.execute('batchStop', { pileIds })).toMatchObject({ ok: true, value: { stopped: pileIds } })
      expect((await composition.snapshot()).piles).toMatchObject(pileIds.map((pileCode) => ({ pileCode, status: 'STOPPED' })))
    } finally {
      await Promise.allSettled([composition.close(), app.close(), platform.close()])
    }
  })

  it('keeps runtime gun snapshots when a pile name is updated', async () => {
    const dataRoot = await root()
    const holder: { app?: AppService } = {}
    const snapshotSource = async (): Promise<{ piles: unknown[] }> => ({
      piles: (await holder.app!.configurations.list()).map((config) => ({
        ...config,
        id: config.pileCode,
        status: 'STOPPED',
        guns: [{ gunCode: '01', phase: 'idle', faults: [] }],
      })),
    })
    const app = new AppService({ dataRoot, snapshotSource })
    holder.app = app
    await app.configurations.create(pile('00000000000007'))
    app.publishSnapshot(await snapshotSource())

    await app.execute('pileUpdate', { pileId: '00000000000007', config: { displayName: '东区慢充桩' } })

    expect(app.getSnapshot()).toMatchObject({ piles: { piles: [{ displayName: '东区慢充桩', guns: [{ gunCode: '01' }] }] } })
    await app.close()
  })

  it('confirms a duplicate import from cached approved content without reopening the picker', async () => {
    const dataRoot = await root()
    const content = JSON.stringify({ schemaVersion: 1, piles: [pile('00000000000008')], scenarios: [], rateSettings: [] })
    const requestContent = vi.fn(async () => ({ content }))
    const app = new AppService({ dataRoot, approvedFilePort: { requestContent, requestDestination: async () => null } })
    await app.execute('pileCreate', { config: pile('00000000000008') })
    await expect(app.execute('configurationImportJson', { kind: 'configuration', format: 'json' })).resolves.toMatchObject({ ok: false, error: { code: 'IMPORT_CONFIRMATION_REQUIRED' } })
    await expect(app.execute('configurationImportJson', { kind: 'configuration', format: 'json', confirm: true })).resolves.toMatchObject({ ok: true })
    expect(requestContent).toHaveBeenCalledTimes(1)
    await app.close()
  })

  it('opens a fresh picker after duplicate import confirmation is canceled', async () => {
    const dataRoot = await root()
    const duplicate = JSON.stringify({ schemaVersion: 1, piles: [pile('00000000000008')], scenarios: [], rateSettings: [] })
    const fresh = JSON.stringify({ schemaVersion: 1, piles: [pile('00000000000009')], scenarios: [], rateSettings: [] })
    const requestContent = vi.fn().mockResolvedValueOnce({ content: duplicate }).mockResolvedValueOnce({ content: fresh })
    const app = new AppService({ dataRoot, approvedFilePort: { requestContent, requestDestination: async () => null } })
    await app.execute('pileCreate', { config: pile('00000000000008') })
    await expect(app.execute('configurationImportJson', { kind: 'configuration', format: 'json' })).resolves.toMatchObject({ ok: false, error: { code: 'IMPORT_CONFIRMATION_REQUIRED' } })
    await expect(app.execute('configurationImportJson', { kind: 'configuration', format: 'json' })).resolves.toMatchObject({ ok: true })
    expect(requestContent).toHaveBeenCalledTimes(2)
    expect(valueOf(await app.execute('pileList', { pageSize: 10 }))).toEqual([expect.objectContaining({ pileCode: '00000000000009' })])
    await app.close()
  })

  it('returns an explicit canceled import without publishing a snapshot', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot, approvedFilePort: { requestContent: async () => null, requestDestination: async () => null } })
    const revision = app.getSnapshot().revision
    await expect(app.execute('configurationImportCsv', { kind: 'configuration', format: 'csv' })).resolves.toMatchObject({ ok: true, value: { canceled: true } })
    expect(app.getSnapshot().revision).toBe(revision)
    await app.close()
  })
  it('composes configuration operations and preserves monotonic snapshots across restart', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    await app.ready
    expect((await app.execute('pileCreate', { config: pile('00000000000001') })).ok).toBe(true)
    expect(valueOf(await app.execute('pileGet', { pileId: '00000000000001' }))).toMatchObject({ pileCode: '00000000000001' })
    const first = app.publishSnapshot({ value: 1n })
    const second = app.publishSnapshot({ value: 2n })
    expect(() => { (app.getSnapshot().piles as { value: string }).value = 'mutated' }).toThrow()
    expect(second.revision).toBeGreaterThan(first.revision)
    await app.close()
    const restarted = new AppService({ dataRoot })
    await restarted.ready
    const recovered = restarted.publishSnapshot({ value: 3n })
    expect(recovered.revision).toBeGreaterThan(second.revision)
    expect(valueOf(await restarted.execute('pileList', { pageSize: 10 }))).toHaveLength(1)
    await restarted.close()
  })

  it('does not publish or persist a lower revision when publish races ready initialization', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    const first = app.publishSnapshot({ raced: true })
    await app.ready
    const second = app.publishSnapshot({ raced: false })
    expect(second.revision).toBeGreaterThan(first.revision)
    await app.close()
    const restarted = new AppService({ dataRoot })
    await restarted.ready
    expect(restarted.publishSnapshot({ recovered: true }).revision).toBeGreaterThan(second.revision)
    await restarted.close()
  })

  it('starts synchronously above a persisted revision before ready resolves', async () => {
    const dataRoot = await root()
    const seed = new AppService({ dataRoot })
    await seed.ready
    seed.publishSnapshot({ seed: true })
    await seed.publishSnapshot({ seed: true })
    await seed.publishSnapshot({ seed: true })
    await seed.publishSnapshot({ seed: true })
    await seed.publishSnapshot({ seed: true })
    await seed.close()
    const restarted = new AppService({ dataRoot })
    const immediate = restarted.publishSnapshot({ immediate: true })
    expect(immediate.revision).toBeGreaterThanOrEqual(6)
    await restarted.close()
  })

  it('uses a directly persisted revision for every immediate public entry', async () => {
    const dataRoot = await root()
    const settings = new ToolSettingsRepository({ dataRoot })
    await settings.updateSnapshotRevision(5)
    const app = new AppService({ dataRoot })
    const snapshot = app.publishSnapshot({ immediate: true })
    expect(snapshot.revision).toBeGreaterThanOrEqual(6)
    expect(app.getSnapshot().revision).toBeGreaterThanOrEqual(6)
    await app.ready
    expect(app.getSnapshot().revision).toBeGreaterThanOrEqual(6)
    await app.close()
  })

  it('initializes the cached snapshot baseline at the persisted revision', async () => {
    const dataRoot = await root()
    const settings = new ToolSettingsRepository({ dataRoot })
    await settings.updateSnapshotRevision(5)
    const app = new AppService({ dataRoot })
    expect(app.getSnapshot().revision).toBeGreaterThanOrEqual(5)
    expect(valueOf(await app.execute('getSnapshot', {}))).toMatchObject({ revision: 5 })
    expect(valueOf(await app.execute('bootstrap', {}))).toMatchObject({ snapshot: { revision: 5 } })
    await app.close()
  })

  it('uses approved configuration content and destination without accepting renderer paths', async () => {
    const dataRoot = await root()
    let content: string | null = JSON.stringify({ schemaVersion: 1, piles: [pile('00000000000002')], scenarios: [], rateSettings: [{ modelCode: '0001', sharpElectricityRate: '1', sharpServiceRate: '2', peakElectricityRate: '3', peakServiceRate: '4', flatElectricityRate: '5', flatServiceRate: '6', valleyElectricityRate: '7', valleyServiceRate: '8', lossPercent: 0, periods: Array(48).fill(0) }] })
    let exported = ''
    const app = new AppService({ dataRoot, approvedFilePort: {
      requestContent: async () => content ? { content } : null,
      requestDestination: async () => ({ write: async (value: string) => { exported = value } }),
    } })
    await expect(app.execute('configurationImportJson', { path: 'C:\\secret.json' })).resolves.toMatchObject({ ok: false })
    expect((await app.execute('configurationImportJson', { kind: 'configuration', format: 'json' })).ok).toBe(true)
    content = '{invalid}'
    expect((await app.execute('configurationImportJson', { kind: 'configuration', format: 'json' })).ok).toBe(false)
    expect(valueOf(await app.execute('pileList', { pageSize: 10 }))).toHaveLength(1)
    expect((await app.execute('configurationExport', { kind: 'configuration', redactSensitive: true })).ok).toBe(true)
    expect(exported).toContain('00000000000002')
    expect(JSON.parse(exported).rateSettings).toHaveLength(1)
    await app.close()
  })

  it('resolves persisted configuration before handing it to bundle exports', async () => {
    const dataRoot = await root()
    const exportBundle = vi.fn(async () => undefined)
    const destination = path.join(dataRoot, 'bundle')
    const app = new AppService({ dataRoot, exportServiceFactory: () => ({ exportBundle } as never), exportDestinationPort: { requestDestination: async () => ({ destination }) } })
    await app.ready
    await app.execute('pileCreate', { config: pile('12345678901234') })
    expect((await app.execute('testBundleExport', { kind: 'test-bundle', redactSensitive: true })).ok).toBe(true)
    expect(exportBundle).toHaveBeenCalledWith(expect.objectContaining({ config: expect.arrayContaining([expect.objectContaining({ pileCode: '12345678901234' })]) }))
    await app.close()
  })

  it('persists tool settings and rejects invalid retention values', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    expect((await app.execute('testClockOffsetUpdate', { offsetMs: 1000 })).ok).toBe(true)
    expect(valueOf(await app.execute('testClockOffsetGet', {}))).toEqual({ offsetMs: 1000 })
    expect((await app.execute('retentionUpdate', { days: 0 })).ok).toBe(false)
    await app.close()
    const restarted = new AppService({ dataRoot })
    expect(valueOf(await restarted.execute('testClockOffsetGet', {}))).toEqual({ offsetMs: 1000 })
    await restarted.close()
  })

  it('routes lifecycle, scenario, order, resend and billing import operations through explicit ports', async () => {
    const dataRoot = await root()
    const calls: string[] = []
    const operations = ['batchStart', 'batchStop', 'pileDisconnect', 'pileRecover', 'pileRestart', 'scenarioApply', 'pauseScenario', 'resumeScenario', 'nextStage', 'injectFault', 'manualResend', 'orderList', 'orderQuery', 'effectiveBillingQuery', 'platformQuery', 'billingPresetImport'] as const
    const operationPorts = Object.fromEntries(operations.map((operation) => [operation, async () => { calls.push(operation); return { operation } }]))
    const app = new AppService({ dataRoot, operationPorts })
    const inputs: Record<string, unknown> = {
      batchStart: { pileIds: ['00000000000001'] }, batchStop: { pileIds: ['00000000000001'] }, pileDisconnect: { pileId: '00000000000001' }, pileRecover: { pileId: '00000000000001' }, pileRestart: { pileId: '00000000000001' }, scenarioApply: { pileId: '00000000000001', gunId: '01', pileType: 'DC', scenarioId: 'scenario', scope: 'current-gun' },
      pauseScenario: { pileId: '00000000000001' }, resumeScenario: { pileId: '00000000000001' }, nextStage: { pileId: '00000000000001', gunId: '01' },
      injectFault: { scope: { kind: 'CURRENT_GUN', target: { pileId: '00000000000001', gunId: '01', pileType: 'DC' } }, fault: { type: 'CRC_CORRUPTION' } }, manualResend: { orderId: 'order' }, orderList: { pageSize: 100 }, orderQuery: { orderId: 'order' },
      effectiveBillingQuery: { pileId: '00000000000001' }, platformQuery: { pileId: '00000000000001' }, billingPresetImport: { kind: 'billing-presets', format: 'json' },
    }
    for (const operation of operations) expect((await app.execute(operation, inputs[operation])).ok).toBe(true)
    expect(calls).toEqual(operations)
    await app.close()
  })

  it('rejects a runtime composition that omits a required operation port at construction', async () => {
    const dataRoot = await root()
    expect(() => new AppService({ dataRoot, requiredOperations: ['manualResend'] })).toThrow(/manualResend/)
  })

  it('cancels a pending subscription before ready registration', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    const observer = vi.fn()
    app.subscribe('pending', observer)
    app.unsubscribe('pending')
    await app.ready
    app.publishSnapshot({ after: true })
    await Promise.resolve()
    expect(observer).not.toHaveBeenCalled()
    await app.close()
  })

  it('publishes appended log entries through active subscriptions', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    await app.ready
    const log = await app.sessionLogPromise
    const observer = vi.fn()
    app.subscribe('logs', observer)
    await Promise.resolve()

    await log.appendFrameEvent({
      timestamp: 2, pileId: '00000000000001', gunId: '01', direction: 'OUT', sequence: 7, type: 0x12,
      parseResult: 'OK', crc: 'VALID', hex: '6804',
    })

    await vi.waitFor(() => expect(observer).toHaveBeenCalledWith(expect.objectContaining({
      log: expect.objectContaining({ pileId: '00000000000001', gunId: '01', type: 0x12 }),
    })))
    await app.close()
  })

  it('surfaces snapshot persistence failures during close', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    await app.ready
    vi.spyOn(app.toolSettings, 'updateSnapshotRevision').mockRejectedValue(new Error('snapshot disk failure'))
    app.publishSnapshot({ failure: true })
    await expect(app.close()).rejects.toThrow(/snapshot disk failure/)
  })

  it('closes the session log before surfacing snapshot persistence failure', async () => {
    const dataRoot = await root()
    const app = new AppService({ dataRoot })
    await app.ready
    const log = await app.sessionLogPromise
    const close = vi.spyOn(log, 'close')
    vi.spyOn(app.toolSettings, 'updateSnapshotRevision').mockRejectedValue(new Error('snapshot close failure'))
    app.publishSnapshot({ failure: true })
    await expect(app.close()).rejects.toThrow(/snapshot close failure/)
    expect(close).toHaveBeenCalledTimes(1)
  })
})
