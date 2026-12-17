import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import ScenarioForm from '../../src/renderer/src/components/ScenarioForm.vue'
import ScenarioView from '../../src/renderer/src/views/ScenarioView.vue'
import { createDefaultScenario, createScenariosStore } from '../../src/renderer/src/stores/scenarios'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })

describe('scenario templates and controls', () => {
  it('uses named template CRUD and current-gun/all-same-type scenario commands', async () => {
    const scenario = createDefaultScenario('DC')
    const api = {
      scenarioList: vi.fn(async () => success('scenarioList', [scenario])),
      scenarioSave: vi.fn(async () => success('scenarioSave', scenario)),
      scenarioLoad: vi.fn(async () => success('scenarioLoad', scenario)),
      scenarioDelete: vi.fn(async () => success('scenarioDelete', true)),
      scenarioApply: vi.fn(async () => success('scenarioApply', { status: 'applied' })),
      pauseScenario: vi.fn(async () => success('pauseScenario', { status: 'applied' })),
      resumeScenario: vi.fn(async () => success('resumeScenario', { status: 'applied' })),
      nextStage: vi.fn(async () => success('nextStage', { status: 'applied' })),
    }
    const store = createScenariosStore(api as never)
    await store.refreshTemplates()
    await store.saveTemplate(scenario)
    await store.loadTemplate(scenario.id)
    await store.deleteTemplate(scenario.id)
    await store.applyScenario({ pileId: '12345678901234', gunId: '01', pileType: 'DC' }, scenario.id, 'ALL_SAME_TYPE')
    await store.pause('12345678901234')
    await store.resume('12345678901234')
    await store.nextStage('12345678901234', '01')

    expect(api.scenarioList).toHaveBeenCalledWith({ pageSize: 100 })
    expect(api.scenarioSave).toHaveBeenCalledWith({ scenarioId: scenario.id, scenario })
    expect(api.scenarioLoad).toHaveBeenCalledWith({ scenarioId: scenario.id })
    expect(api.scenarioDelete).toHaveBeenCalledWith({ scenarioId: scenario.id })
    expect(api.scenarioApply).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01', pileType: 'DC', scenarioId: scenario.id, scope: 'all-same-type' })
    expect(api.pauseScenario).toHaveBeenCalledWith({ pileId: '12345678901234' })
    expect(api.resumeScenario).toHaveBeenCalledWith({ pileId: '12345678901234' })
    expect(api.nextStage).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01' })
  })

  it('renders both modes, both power strategies, four speeds, five end conditions and scope controls', () => {
    const store = createScenariosStore({} as never)
    const wrapper = mount(ScenarioForm, { props: { store, target: { pileId: '12345678901234', gunId: '01', pileType: 'DC' } }, global: { plugins: [ElementPlus] } })
    for (const label of ['自动推进', '手动推进', '指定功率', '电压 × 电流', '1×', '10×', '60×', '3600×', '不自动停止', 'SOC', '电量', '金额', '时长', '当前枪', '全部同类型枪']) expect(wrapper.text()).toContain(label)
    for (const field of ['powerKw', 'voltageV', 'currentA', 'batteryCapacityKwh', 'batteryTemperatureCelsius', 'initialSoc', 'targetSoc', 'realtimeReportIntervalSeconds', 'endTarget']) expect(wrapper.find(`[data-scenario-field="${field}"]`).exists(), field).toBe(true)
  })

  it('submits AC with bms null and shows current/next interval/next order progress', async () => {
    const scenario = createDefaultScenario('AC')
    const api = { scenarioSave: vi.fn(async (request: unknown) => { void request; return success('scenarioSave', scenario) }) }
    const store = createScenariosStore(api as never)
    store.setProgress('12345678901234:01', { currentStage: 'AC_CHARGING', nextStage: 'AC_STOPPING', currentInterval: ['功率', '倍率'], nextOrder: ['电池容量', '初始 SOC'] })
    const wrapper = mount(ScenarioView, { props: { store, initialScenario: scenario, target: { pileId: '12345678901234', gunId: '01', pileType: 'AC' } }, global: { plugins: [ElementPlus] } })
    await wrapper.find('[data-testid="scenario-save"]').trigger('click')
    expect((api.scenarioSave.mock.calls[0]![0] as { scenario: { bms: unknown } }).scenario.bms).toBeNull()
    expect(wrapper.findAll('.progress-band > div').map((item) => [item.get('dt').text(), item.get('dd').text()])).toEqual([
      ['当前阶段', 'AC_CHARGING'],
      ['下一阶段', 'AC_STOPPING'],
      ['下周期生效', '功率、倍率'],
      ['下单生效', '电池容量、初始 SOC'],
    ])
  })
})
