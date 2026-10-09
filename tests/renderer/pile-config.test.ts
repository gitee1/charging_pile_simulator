import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { PILE_FIELD_DESCRIPTORS, TWO_WHEEL_FIELD_DESCRIPTORS, createDefaultPileConfig, createDefaultTwoWheelPileConfig } from '../../src/core/domain/pile-fields'
import PileConfigView from '../../src/renderer/src/views/PileConfigView.vue'
import { createPilesStore } from '../../src/renderer/src/stores/piles'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })
type ConfigVm = { form: Record<string, unknown>; changePileType(type: 'AC' | 'DC'): void; changeProtocolFamily(family: 'V16' | 'TWO_WHEEL'): void; submit(): Promise<boolean>; nonstandardPeriod: boolean; importConfiguration(format: 'json' | 'csv'): Promise<void>; exportConfiguration(): Promise<void> }

describe('pile configuration view', { timeout: 15_000 }, () => {
  it('keeps the browser-safe descriptor contract exact', () => {
    expect(PILE_FIELD_DESCRIPTORS).toHaveLength(23)
    expect(PILE_FIELD_DESCRIPTORS.map(({ key }) => key)).toEqual(['pileCode', 'displayName', 'pileType', 'ratedPowerKw', 'gunCount', 'protocolVersion', 'programVersion', 'networkType', 'simNumber', 'carrier', 'host', 'port', 'loginTimeout', 'authTimeout', 'heartbeatInterval', 'idleRealtimeInterval', 'chargingRealtimeInterval', 'bmsInterval', 'reconnectDelays', 'disconnectPolicy', 'unpluggedStartPolicy', 'billRetryPolicy', 'defaultScenarioId'])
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
    expect(Object.keys(config).sort()).toEqual(['gunDisplayNames', 'gunQrCodeLinks', ...PILE_FIELD_DESCRIPTORS.map(({ key }) => key)].sort())
  })

  it('loads and submits every descriptor with non-default values unchanged', async () => {
    const expected: Record<string, unknown> = { pileCode: '12345678901234', displayName: '', pileType: 'AC', ratedPowerKw: '8.125', gunCount: 3, protocolVersion: 17, programVersion: 'V2.3', networkType: 'LAN', simNumber: '13800138000', carrier: 'MOBILE', host: '2001:db8::2', port: 9100, loginTimeout: 12, authTimeout: 42, heartbeatInterval: 11, idleRealtimeInterval: 301, chargingRealtimeInterval: 16, bmsInterval: 17, reconnectDelays: [3, 7, 11], disconnectPolicy: 'STOP_IMMEDIATELY', unpluggedStartPolicy: 'STRICT_IMMEDIATE_FAILURE', billRetryPolicy: 'FIVE_MINUTE_ONCE', defaultScenarioId: 'night_test', gunQrCodeLinks: { '01': 'https://example.com/charge/01' }, gunDisplayNames: { '01': '一号枪' } }
    const api = { pileUpdate: vi.fn(async (request: unknown) => { void request; return success('pileUpdate', {}) }), getSnapshot: vi.fn(async (request: unknown) => { void request; return success('getSnapshot', { revision: 1, piles: [{ ...expected, status: 'STOPPED' }] }) }) }
    const store = createPilesStore(api as never)
    const wrapper = mount(PileConfigView, { props: { store }, global: { plugins: [ElementPlus] } })
    store.consumeSnapshot({ revision: 1, piles: [{ ...expected, status: 'STOPPED' }] })
    await nextTick()
    const vm = wrapper.vm as unknown as ConfigVm
    await vm.submit()
    expect((api.pileUpdate.mock.calls[0]![0] as { config: Record<string, unknown> }).config).toEqual(expected)
  })

  it('loads the already selected pile when entering the configuration view', async () => {
    const store = createPilesStore({} as never)
    store.consumeSnapshot({ revision: 1, piles: [{
      pileCode: '12345678901234',
      displayName: '一号快充桩',
      pileType: 'AC',
      protocolFamily: 'V16',
      status: 'STOPPED',
      gunCount: 2,
      protocolVersion: 16,
      programVersion: 'V2.3',
    }] })

    const wrapper = mount(PileConfigView, { props: { store }, global: { plugins: [ElementPlus] } })
    await nextTick()

    const vm = wrapper.vm as unknown as ConfigVm
    expect(vm.form.pileCode).toBe('12345678901234')
    expect(vm.form.displayName).toBe('一号快充桩')
    expect(vm.form.pileType).toBe('AC')
    expect(vm.form.gunCount).toBe(2)
    expect(wrapper.find('.editor-title h2').text()).toContain('编辑 12345678901234')
  })

  it('keeps the form blank when entering explicit create mode with a pile selected', async () => {
    const store = createPilesStore({} as never)
    store.consumeSnapshot({ revision: 1, piles: [{
      pileCode: '12345678901234',
      displayName: '一号快充桩',
      pileType: 'AC',
      protocolFamily: 'V16',
      status: 'STOPPED',
      gunCount: 2,
      protocolVersion: 16,
    }] })

    const wrapper = mount(PileConfigView, { props: { store, create: true }, global: { plugins: [ElementPlus] } })
    await nextTick()

    const vm = wrapper.vm as unknown as ConfigVm
    expect(vm.form.pileCode).toBe('')
    expect(vm.form.displayName).toBe('')
    expect(wrapper.find('.editor-title h2').text()).toContain('新建充电桩')

    await wrapper.find('.pile-main').trigger('click')
    await nextTick()
    expect(vm.form.pileCode).toBe('12345678901234')
    expect(wrapper.find('.editor-title h2').text()).toContain('编辑 12345678901234')
  })

  it('reveals and submits the independent two-wheel protocol identity fields', async () => {
    const api = {
      pileCreate: vi.fn(async (request: unknown) => { void request; return success('pileCreate', {}) }),
      getSnapshot: vi.fn(async (request: unknown) => { void request; return success('getSnapshot', { revision: 1, piles: [] }) }),
    }
    const store = createPilesStore(api as never)
    const wrapper = mount(PileConfigView, { props: { store }, global: { plugins: [ElementPlus] } })
    const vm = wrapper.vm as unknown as ConfigVm
    vm.changeProtocolFamily('TWO_WHEEL')
    await nextTick()
    expect(vm.form.protocolVersion).toBe(createDefaultTwoWheelPileConfig().protocolVersion)
    for (const field of TWO_WHEEL_FIELD_DESCRIPTORS) {
      expect(wrapper.find(`[data-field="${field.key}"]`).exists(), field.key).toBe(true)
      expect(wrapper.text()).toContain(field.label)
    }
    vm.form.pileCode = '1234567890123456'
    expect(await vm.submit()).toBe(true)
    const config = (api.pileCreate.mock.calls[0]![0] as { config: Record<string, unknown> }).config
    expect(config).toMatchObject({
      protocolFamily: 'TWO_WHEEL',
      pileCode: '1234567890123456',
      portCount: 2,
      protocolVersion: 58,
      simNumber: '13800138000000000000',
      moduleId: '6543210987654321',
    })
    expect(Object.keys(config).sort()).toEqual(['gunDisplayNames', 'gunQrCodeLinks', 'protocolFamily', ...TWO_WHEEL_FIELD_DESCRIPTORS.map(({ key }) => key)].sort())
    for (const automotiveField of ['ratedPowerKw', 'gunCount', 'authTimeout', 'idleRealtimeInterval', 'chargingRealtimeInterval', 'bmsInterval', 'disconnectPolicy', 'unpluggedStartPolicy', 'billRetryPolicy', 'defaultScenarioId', 'vin', 'bms']) {
      expect(config).not.toHaveProperty(automotiveField)
    }
  })

  it('uses path-free import/export bridge requests and surfaces nonstandard periods', async () => {
    const api = {
      configurationImportJson: vi.fn(async (request: unknown) => { void request; return success('configurationImportJson', { canceled: true }) }),
      configurationImportCsv: vi.fn(async (request: unknown) => { void request; return success('configurationImportCsv', { canceled: true }) }),
      configurationExport: vi.fn(async (request: unknown) => { void request; return success('configurationExport', { exported: true }) }),
      getSnapshot: vi.fn(async (request: unknown) => { void request; return success('getSnapshot', { revision: 1, piles: [] }) }),
    }
    const store = createPilesStore(api as never)
    const wrapper = mount(PileConfigView, { props: { store }, global: { plugins: [ElementPlus] } })
    const vm = wrapper.vm as unknown as ConfigVm
    vm.form.heartbeatInterval = 11
    expect(vm.nonstandardPeriod).toBe(true)
    await vm.importConfiguration('json')
    await vm.importConfiguration('csv')
    await vm.exportConfiguration()
    expect(api.configurationImportJson).toHaveBeenCalledWith({ kind: 'configuration', format: 'json' })
    expect(api.configurationImportCsv).toHaveBeenCalledWith({ kind: 'configuration', format: 'csv' })
    expect(api.configurationExport).toHaveBeenCalledWith({ kind: 'configuration', redactSensitive: true })
    expect(JSON.stringify([api.configurationImportJson.mock.calls, api.configurationExport.mock.calls])).not.toMatch(/[A-Za-z]:\\|(?:path|filePath)/i)
  })

  it('keeps duplicate import confirmation on the same fixed operation', async () => {
    const duplicate = { contractVersion: 'v1', operation: 'configurationImportJson', ok: false as const, error: { code: 'IMPORT_CONFIRMATION_REQUIRED', message: 'Duplicate pile codes require confirmation' } }
    const api = { configurationImportJson: vi.fn().mockResolvedValueOnce(duplicate).mockResolvedValueOnce(success('configurationImportJson', [])), getSnapshot: vi.fn(async () => success('getSnapshot', { revision: 2, piles: [] })) }
    const store = createPilesStore(api as never)
    await store.importConfiguration('json')
    expect(store.error).toContain('桩号已存在')
    await store.importConfiguration('json', true)
    expect(api.configurationImportJson).toHaveBeenNthCalledWith(1, { kind: 'configuration', format: 'json' })
    expect(api.configurationImportJson).toHaveBeenNthCalledWith(2, { kind: 'configuration', format: 'json', confirm: true })
  })
})
