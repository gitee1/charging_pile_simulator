import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

import BillingPeriods from '../../src/renderer/src/components/BillingPeriods.vue'
import ToolSettingsPanel from '../../src/renderer/src/components/ToolSettingsPanel.vue'
import BillingModelView from '../../src/renderer/src/views/BillingModelView.vue'
import OrdersView from '../../src/renderer/src/views/OrdersView.vue'
import PlatformSettingsView from '../../src/renderer/src/views/PlatformSettingsView.vue'
import { createDetailsStore, createEmptyBillingPreset } from '../../src/renderer/src/stores/details'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })
const preset = () => ({
  ...createEmptyBillingPreset(), id: 'night', name: '夜间测试',
  model: {
    modelCode: '1001', sharpElectricityRate: '12345', sharpServiceRate: '23456', peakElectricityRate: '34567', peakServiceRate: '45678',
    flatElectricityRate: '56789', flatServiceRate: '67890', valleyElectricityRate: '78901', valleyServiceRate: '89012', lossPercent: 5,
    periods: Array.from({ length: 48 }, (_, index) => index % 4),
  },
})

describe('billing, platform and order detail views', () => {
  it('uses named preset CRUD/import operations and keeps exact five-decimal rate text', async () => {
    const value = preset()
    const api = {
      billingPresetList: vi.fn(async () => success('billingPresetList', [value])), billingPresetCreate: vi.fn(async () => success('billingPresetCreate', value)),
      billingPresetUpdate: vi.fn(async () => success('billingPresetUpdate', value)), billingPresetDelete: vi.fn(async () => success('billingPresetDelete', true)),
      billingPresetImport: vi.fn(async () => success('billingPresetImport', [value])),
    }
    const store = createDetailsStore(api as never)
    await store.refreshPresets(); await store.createPreset(value); await store.updatePreset(value.id, value); await store.deletePreset(value.id); await store.importPresets('json')
    expect(api.billingPresetList).toHaveBeenCalledWith({ pageSize: 100 })
    expect(api.billingPresetCreate).toHaveBeenCalledWith({ preset: value })
    expect(api.billingPresetUpdate).toHaveBeenCalledWith({ presetId: 'night', preset: value })
    expect(api.billingPresetDelete).toHaveBeenCalledWith({ presetId: 'night' })
    expect(api.billingPresetImport).toHaveBeenCalledWith({ kind: 'billing-presets', format: 'json' })
    expect(JSON.stringify(api.billingPresetCreate.mock.calls[0])).not.toMatch(/[A-Za-z]:\\|\bpath\b/i)
    expect(store.presets[0]?.model.sharpElectricityRate).toBe('12345')
  })

  it('submits a reactive editor draft as a plain IPC preset', async () => {
    const value = preset()
    const billingPresetUpdate = vi.fn(async () => success('billingPresetUpdate', value))
    const store = createDetailsStore({ billingPresetUpdate } as never)
    await expect(store.updatePreset(value.id, reactive(value))).resolves.toBe(true)
    expect(billingPresetUpdate).toHaveBeenCalledWith({ presetId: value.id, preset: value })
  })

  it('renders eight five-decimal rates, loss and 48 labeled color periods', () => {
    const value = preset()
    const store = createDetailsStore({} as never); store.setPresets([value])
    const wrapper = mount(BillingModelView, { props: { store }, global: { plugins: [ElementPlus] } })
    for (const label of ['尖峰电费', '尖峰服务费', '峰段电费', '峰段服务费', '平段电费', '平段服务费', '谷段电费', '谷段服务费', '损耗率']) expect(wrapper.text()).toContain(label)
    expect(wrapper.text()).toContain('JSON 导入')
    expect(wrapper.text()).toContain('CSV 导入')
    expect(wrapper.findAll('[data-rate-field]')).toHaveLength(8)
    expect(wrapper.text()).toContain('0.12345 元/kWh')
    const periods = mount(BillingPeriods, { props: { modelValue: value.model.periods }, global: { plugins: [ElementPlus] } })
    expect(periods.findAll('[data-period-slot]')).toHaveLength(48)
    for (const label of ['尖', '峰', '平', '谷', '00:00', '23:30']) expect(periods.text()).toContain(label)
  })

  it('loads and updates persistent tool settings while platform values remain read only', async () => {
    const retentionStatus = vi.fn(async () => success('retentionStatus', { days: 30, rolledFileCount: 4, nextCleanupAt: 1_790_000_000_000 }))
    const retentionUpdate = vi.fn(async () => success('retentionUpdate', { days: 90, rolledFileCount: 4, nextCleanupAt: 1_790_086_400_000 }))
    const testClockOffsetGet = vi.fn(async () => success('testClockOffsetGet', { offsetMs: 60000 }))
    const testClockOffsetUpdate = vi.fn(async () => success('testClockOffsetUpdate', { offsetMs: 120000 }))
    const store = createDetailsStore({ retentionStatus, retentionUpdate, testClockOffsetGet, testClockOffsetUpdate } as never)
    await store.loadToolSettings(); await store.updateRetention(90); await store.updateClockOffset(120000)
    expect(retentionUpdate).toHaveBeenCalledWith({ days: 90 })
    expect(testClockOffsetUpdate).toHaveBeenCalledWith({ offsetMs: 120000 })
    expect(store.toolSettings).toMatchObject({ retentionDays: 90, rolledFileCount: 4, testClockOffsetMs: 120000 })
    const tools = mount(ToolSettingsPanel, { props: { store }, global: { plugins: [ElementPlus] } })
    for (const text of ['测试时钟偏移', '持续生效，直到手动恢复', '日志保留天数', '滚动文件 4 个', '下次清理']) expect(tools.text()).toContain(text)
    const platform = mount(PlatformSettingsView, { props: { store, platform: { workAllowed: true, ratedPowerPercent: 80, effectivePowerCapKw: '96.000', modelCode: '2002' } }, global: { plugins: [ElementPlus] } })
    expect(platform.text()).toContain('平台下发（只读）')
    expect(platform.findAll('input:not([readonly])')).toHaveLength(2)
  })

  it('renders all order states and only confirms resend for eligible unconfirmed orders', async () => {
    const manualResend = vi.fn(async () => success('manualResend', { accepted: true }))
    const orderQuery = vi.fn(async () => success('orderQuery', { orderId: 'QUERY-1', status: 'pending', modelCode: '1005', clockOffsetMs: 60, retryCount: 1 }))
    const store = createDetailsStore({ manualResend, orderQuery } as never)
    store.setOrders([
      { orderId: 'ACTIVE-1', status: 'active', modelCode: '1001', clockOffsetMs: 0, retryCount: 0 },
      { orderId: 'PENDING-1', status: 'pending', modelCode: '1001', clockOffsetMs: 10, retryCount: 2 },
      { orderId: 'CONFIRMED-1', status: 'confirmed', modelCode: '1001', clockOffsetMs: 20, retryCount: 1 },
      { orderId: 'ILLEGAL-1', status: 'illegal', modelCode: '1002', clockOffsetMs: 30, retryCount: 3 },
      { orderId: 'EXHAUSTED-1', status: 'exhausted', modelCode: '1003', clockOffsetMs: 40, retryCount: 4 },
      { orderId: 'ZERO-1', status: 'zero-energy', modelCode: '1004', clockOffsetMs: 50, retryCount: 0 },
    ])
    const wrapper = mount(OrdersView, { props: { store, confirmResend: async () => true }, global: { plugins: [ElementPlus] } })
    for (const text of ['充电中', '待确认', '已确认', '非法账单', '重试耗尽', '零电量', '模型 1001', '时钟偏移 10 ms', '重试 2 次']) expect(wrapper.text()).toContain(text)
    expect(wrapper.find('[data-order-id="CONFIRMED-1"] button').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-order-id="PENDING-1"] button').trigger('click')
    expect(manualResend).toHaveBeenCalledWith({ orderId: 'PENDING-1' })
    await wrapper.find('[data-testid="order-query-input"] input').setValue('QUERY-1')
    await wrapper.find('[data-testid="order-query-submit"]').trigger('click')
    expect(orderQuery).toHaveBeenCalledWith({ orderId: 'QUERY-1' })
    expect(store.orders[0]).toMatchObject({ orderId: 'QUERY-1', modelCode: '1005' })
  })

  it('loads order center data on mount instead of staying empty until an exact search', async () => {
    const orderList = vi.fn(async () => success('orderList', {
      items: [{ orderId: 'ACTIVE-1', status: 'active', modelCode: '1001', clockOffsetMs: 0, retryCount: 0 }],
    }))
    const store = createDetailsStore({ orderList } as never)
    const wrapper = mount(OrdersView, { props: { store }, global: { plugins: [ElementPlus] } })

    await vi.waitFor(() => expect(orderList).toHaveBeenCalledWith({ pageSize: 100 }))
    await vi.waitFor(() => expect(wrapper.text()).toContain('ACTIVE-1'))
    expect(wrapper.text()).toContain('充电中')
  })
})
