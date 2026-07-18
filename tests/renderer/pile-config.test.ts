import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import { PILE_FIELD_DESCRIPTORS, createDefaultPileConfig } from '../../src/core/domain/pile-fields'
import PileConfigView from '../../src/renderer/src/views/PileConfigView.vue'
import { createPilesStore } from '../../src/renderer/src/stores/piles'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })
type ConfigVm = { form: Record<string, unknown>; changePileType(type: 'AC' | 'DC'): void; submit(): Promise<boolean>; nonstandardPeriod: boolean; importConfiguration(format: 'json' | 'csv'): Promise<void>; exportConfiguration(): Promise<void> }

describe('pile configuration view', () => {
  it('keeps the browser-safe descriptor contract exact', () => {
    expect(PILE_FIELD_DESCRIPTORS).toHaveLength(22)
    expect(PILE_FIELD_DESCRIPTORS.map(({ key }) => key)).toEqual(['pileCode', 'pileType', 'ratedPowerKw', 'gunCount', 'protocolVersion', 'programVersion', 'networkType', 'simNumber', 'carrier', 'host', 'port', 'loginTimeout', 'authTimeout', 'heartbeatInterval', 'idleRealtimeInterval', 'chargingRealtimeInterval', 'bmsInterval', 'reconnectDelays', 'disconnectPolicy', 'unpluggedStartPolicy', 'billRetryPolicy', 'defaultScenarioId'])
  })
  it('renders a semantic control for every shared pile field descriptor', () => {
    const store = createPilesStore({} as never)
    const wrapper = mount(PileConfigView, { props: { store }, global: { plugins: [ElementPlus] } })
    for (const field of PILE_FIELD_DESCRIPTORS) {
      expect(wrapper.find(`[data-field="${field.key}"]`).exists(), field.key).toBe(true)
      expect(wrapper.text()).toContain(field.label)
    }
  })

  it('roundtrips all descriptor fields and applies AC/DC rated-power defaults', async () => {
    let revision = 0
    const api = {
      pileCreate: vi.fn(async (request: unknown) => { void request; return success('pileCreate', {}) }),
      getSnapshot: vi.fn(async (request: unknown) => { void request; return success('getSnapshot', { revision: ++revision, piles: [] }) }),
    }
    const store = createPilesStore(api as never)
    const wrapper = mount(PileConfigView, { props: { store }, global: { plugins: [ElementPlus] } })
    const vm = wrapper.vm as unknown as ConfigVm
    expect(vm.form.ratedPowerKw).toBe(createDefaultPileConfig('DC').ratedPowerKw)
    vm.changePileType('AC')
    expect(vm.form.ratedPowerKw).toBe(createDefaultPileConfig('AC').ratedPowerKw)
    vm.form.pileCode = '12345678901234'
    await vm.submit()
    const config = (api.pileCreate.mock.calls[0]![0] as { config: Record<string, unknown> }).config
    expect(Object.keys(config).sort()).toEqual(PILE_FIELD_DESCRIPTORS.map(({ key }) => key).sort())
  })

  it('uses path-free import/export bridge requests and surfaces nonstandard periods', async () => {
    const api = {
      configurationImportJson: vi.fn(async (request: unknown) => { void request; return success('configurationImportJson', { canceled: true }) }),
      configurationExport: vi.fn(async (request: unknown) => { void request; return success('configurationExport', { exported: true }) }),
      getSnapshot: vi.fn(async (request: unknown) => { void request; return success('getSnapshot', { revision: 1, piles: [] }) }),
    }
    const store = createPilesStore(api as never)
    const wrapper = mount(PileConfigView, { props: { store }, global: { plugins: [ElementPlus] } })
    const vm = wrapper.vm as unknown as ConfigVm
    vm.form.heartbeatInterval = 11
    expect(vm.nonstandardPeriod).toBe(true)
    await vm.importConfiguration('json')
    await vm.exportConfiguration()
    expect(api.configurationImportJson).toHaveBeenCalledWith({ kind: 'configuration', format: 'json' })
    expect(api.configurationExport).toHaveBeenCalledWith({ kind: 'configuration', redactSensitive: true })
    expect(JSON.stringify([api.configurationImportJson.mock.calls, api.configurationExport.mock.calls])).not.toMatch(/[A-Za-z]:\\|(?:path|filePath)/i)
  })

  it('keeps duplicate import confirmation on the same fixed operation', async () => {
    const duplicate = { contractVersion: 'v1', operation: 'configurationImportJson', ok: false as const, error: { code: 'IMPORT_CONFIRMATION_REQUIRED', message: 'Duplicate pile codes require confirmation' } }
    const api = { configurationImportJson: vi.fn().mockResolvedValueOnce(duplicate).mockResolvedValueOnce(success('configurationImportJson', [])), getSnapshot: vi.fn(async () => success('getSnapshot', { revision: 2, piles: [] })) }
    const store = createPilesStore(api as never)
    await store.importConfiguration('json')
    expect(store.error).toContain('桩号已存在')
    await store.importConfiguration('json')
    expect(api.configurationImportJson).toHaveBeenNthCalledWith(1, { kind: 'configuration', format: 'json' })
    expect(api.configurationImportJson).toHaveBeenNthCalledWith(2, { kind: 'configuration', format: 'json' })
  })
})
