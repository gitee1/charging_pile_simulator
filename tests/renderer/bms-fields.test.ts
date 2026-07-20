import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import BmsFields, { BMS_FIELD_KEYS, currentAmpsToWireRaw, scaledDecimalToProtocol } from '../../src/renderer/src/components/BmsFields.vue'
import ScenarioDrawerHost from '../../src/renderer/src/components/ScenarioDrawerHost.vue'
import { createDrawersStore } from '../../src/renderer/src/stores/drawers'
import { createGunsStore } from '../../src/renderer/src/stores/guns'
import { createDefaultScenario, createScenariosStore } from '../../src/renderer/src/stores/scenarios'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })

describe('BMS fields and contextual commands', () => {
  it('renders every 7.3, 7.4 and 7.9 field with exact HEX/ASCII inputs', () => {
    const scenario = createDefaultScenario('DC')
    const wrapper = mount(BmsFields, { props: { modelValue: scenario.bms! }, global: { plugins: [ElementPlus] } })
    expect(BMS_FIELD_KEYS).toHaveLength(24)
    for (const key of BMS_FIELD_KEYS) expect(wrapper.find(`[data-bms-field="${key}"]`).exists(), key).toBe(true)
    expect(wrapper.find('[data-bms-field="bmsProtocolVersion"] input').attributes('maxlength')).toBe('6')
    expect(wrapper.find('[data-bms-field="batteryPackSerial"] input').attributes('maxlength')).toBe('8')
    expect(wrapper.find('[data-bms-field="vin"] input').attributes('maxlength')).toBe('17')
    expect(wrapper.find('[data-bms-field="softwareVersion"] input').attributes('maxlength')).toBe('16')
  })

  it('converts human decimals exactly and covers the signed current wire endpoints', () => {
    expect(scaledDecimalToProtocol('24.00', 2)).toBe('2400')
    expect(scaledDecimalToProtocol('6553.5', 1)).toBe('65535')
    expect(currentAmpsToWireRaw('-400.0')).toBe(0)
    expect(currentAmpsToWireRaw('0.0')).toBe(4000)
    expect(currentAmpsToWireRaw('6153.5')).toBe(65535)
    expect(() => currentAmpsToWireRaw('6153.6')).toThrow()
  })

  it('hides BMS actions for AC and exposes only ready/timeout/abort for DC', async () => {
    const bmsReady = vi.fn(async () => success('bmsReady', { accepted: true, status: 'accepted' }))
    const bmsAbnormal = vi.fn(async () => success('bmsAbnormal', { accepted: true, status: 'accepted' }))
    const store = createScenariosStore({ bmsReady, bmsAbnormal } as never)
    const drawers = createDrawersStore()
    drawers.openScenario('12345678901234:01')
    const guns = createGunsStore({} as never)
    guns.consumeSnapshot({ revision: 1, piles: [{ pileCode: '12345678901234', pileType: 'AC', guns: [{ gunCode: '01' }] }] })
    const ac = mount(ScenarioDrawerHost, { props: { store, drawers, guns }, global: { plugins: [ElementPlus] } })
    expect(ac.find('[aria-label="BMS 就绪"]').exists()).toBe(false)
    expect(ac.text()).not.toContain('BMS 超时')
    const auto = mount(ScenarioDrawerHost, { props: { store, drawers, targetPileType: 'DC', targetMode: 'AUTO' }, global: { plugins: [ElementPlus] } })
    expect(auto.find('[aria-label="BMS 就绪"]').exists()).toBe(false)
    expect(auto.find('[aria-label="BMS 异常"]').exists()).toBe(true)
    const dc = mount(ScenarioDrawerHost, { props: { store, drawers, targetPileType: 'DC', targetMode: 'MANUAL' }, global: { plugins: [ElementPlus] } })
    expect(dc.find('[aria-label="BMS 就绪"]').exists()).toBe(true)
    expect(dc.text()).toContain('BMS 超时')
    expect(dc.text()).toContain('充电中止')
    expect(dc.text()).not.toContain('伪造 BMS 状态')
    await dc.find('[aria-label="BMS 就绪"]').trigger('click')
    expect(bmsReady).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01' })
  })

  it('surfaces the main-process AC rejection instead of manufacturing BMS state', async () => {
    const rejected = { contractVersion: 'v1', operation: 'bmsReady', ok: true as const, value: { accepted: false, status: 'rejected', reason: 'BMS 就绪仅支持直流桩' } }
    const store = createScenariosStore({ bmsReady: vi.fn(async () => rejected) } as never)
    await expect(store.bmsReady({ pileId: '12345678901234', gunId: '01', pileType: 'AC' })).resolves.toBe(false)
    expect(store.error).toBe('BMS 就绪仅支持直流桩')
  })

  it('reveals BMS ready when the live drawer form switches to manual mode', async () => {
    const store = createScenariosStore({} as never)
    const drawers = createDrawersStore(); drawers.openScenario('12345678901234:01')
    const wrapper = mount(ScenarioDrawerHost, { props: { store, drawers, targetPileType: 'DC' }, global: { plugins: [ElementPlus] } })
    expect(wrapper.find('[aria-label="BMS 就绪"]').exists()).toBe(false)
    await wrapper.find('input[value="MANUAL"]').setValue(true)
    await nextTick()
    expect(wrapper.find('[aria-label="BMS 就绪"]').exists()).toBe(true)
  })
})
