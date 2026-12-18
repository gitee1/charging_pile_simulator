import { mount } from '@vue/test-utils'
import ElementPlus, { ElDatePicker, ElSelect } from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

import type { OrderListItem, RequestOf } from '../../src/shared/ipc-contract'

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

  it('shows order details and resend restrictions while refreshing the list after an eligible resend', async () => {
    const rows = [
      order('ACTIVE-1', { status: 'active', resendDisabledReason: '结算后可补传' }),
      order('PENDING-1'),
      order('CONFIRMED-1', { status: 'confirmed', resendDisabledReason: '平台已确认，无需补传' }),
      order('ILLEGAL-1', { status: 'illegal' }),
      order('EXHAUSTED-1', { status: 'exhausted', resendDisabledReason: '桩登录平台后可补传' }),
      order('ZERO-1', { status: 'zero-energy' }),
    ]
    const manualResend = vi.fn(async () => success('manualResend', { accepted: true }))
    const orderList = vi.fn(async () => success('orderList', { items: rows, total: rows.length, page: 1 }))
    const store = createDetailsStore({ manualResend, orderList } as never)
    const confirmResend = vi.fn(async () => true)
    const wrapper = mount(OrdersView, { props: { store, confirmResend }, global: { plugins: [ElementPlus] } })
    await vi.waitFor(() => expect(wrapper.text()).toContain('PENDING-1'))
    for (const text of ['充电中', '待确认', '已确认', '非法账单', '重试耗尽', '零电量', '东区测试桩', '快充枪 01', '1.0250', '1.2300', '2026-12-18 08:00:00', '2026-12-18 08:30:00']) {
      expect(wrapper.text()).toContain(text)
    }

    const pending = wrapper.get('[data-order-id="PENDING-1"]')
    const confirmed = wrapper.get('[data-order-id="CONFIRMED-1"]')
    const offline = wrapper.get('[data-order-id="EXHAUSTED-1"]')
    expect(confirmed.text()).toContain('平台已确认，无需补传')
    expect(confirmed.get('.order-action button').attributes('disabled')).toBeDefined()
    expect(offline.text()).toContain('桩登录平台后可补传')
    expect(offline.get('.order-action button').attributes('disabled')).toBeDefined()
    expect(pending.get('.order-action button').attributes('disabled')).toBeUndefined()
    await pending.get('.order-action button').trigger('click')
    expect(confirmResend).toHaveBeenCalledOnce()
    expect(manualResend).toHaveBeenCalledWith({ orderId: 'PENDING-1', pileId: '10000000000001' })
    await vi.waitFor(() => expect(wrapper.text()).toContain('补传请求已发送。'))
    expect(orderList).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('submits combined filters, pages over the result and resets to the first unfiltered page', async () => {
    const orderList = vi.fn(async (request: RequestOf<'orderList'>) => {
      const items = request.keyword ? [order('SECOND-1')] : [order(request.page === 2 ? 'SECOND-1' : 'FIRST-1')]
      return success('orderList', { items, total: request.keyword ? 1 : 51, page: request.page })
    })
    const store = createDetailsStore({ orderList } as never)
    const wrapper = mount(OrdersView, { props: { store }, global: { plugins: [ElementPlus] } })
    await vi.waitFor(() => expect(wrapper.text()).toContain('FIRST-1'))
    expect(orderList).toHaveBeenCalledWith({ pageSize: 50, page: 1 })
    await wrapper.findAll('.order-pagination button')[1].trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('SECOND-1'))
    expect(orderList).toHaveBeenLastCalledWith({ pageSize: 50, page: 2 })

    const from = new Date(2026, 11, 18, 8)
    const to = new Date(2026, 11, 18, 9)
    await wrapper.get('#order-keyword').setValue('  SECOND  ')
    await wrapper.get('#order-pileKeyword').setValue('东区')
    await wrapper.get('#order-gunKeyword').setValue('01')
    await wrapper.get('input[type="checkbox"]').setValue(true)
    wrapper.getComponent(ElSelect).vm.$emit('update:modelValue', 'pending')
    wrapper.get('[data-order-filter="from"]').getComponent(ElDatePicker).vm.$emit('update:modelValue', from)
    wrapper.get('[data-order-filter="to"]').getComponent(ElDatePicker).vm.$emit('update:modelValue', to)
    await wrapper.get('form').trigger('submit')
    expect(orderList).toHaveBeenLastCalledWith({
      pageSize: 50, page: 1, keyword: 'SECOND', pileKeyword: '东区', gunKeyword: '01', status: 'pending',
      from: from.getTime(), to: to.getTime() + 999, resendable: true,
    })
    await vi.waitFor(() => expect(wrapper.text()).toContain('第 1 / 1 页'))
    await wrapper.get('.order-buttons button').trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('FIRST-1'))
    expect(orderList).toHaveBeenLastCalledWith({ pageSize: 50, page: 1 })
    expect(wrapper.get<HTMLInputElement>('#order-keyword').element.value).toBe('')
    expect(wrapper.get<HTMLInputElement>('input[type="checkbox"]').element.checked).toBe(false)
    wrapper.unmount()
  })
})

function order(orderId: string, values: Partial<OrderListItem> = {}): OrderListItem {
  const startAt = new Date(2026, 11, 18, 8).getTime()
  return {
    orderId, pileCode: '10000000000001', pileId: '10000000000001', pileName: '东区测试桩',
    gunCode: '01', gunName: '快充枪', protocolFamily: 'V16', status: 'pending', createdAt: startAt,
    startAt, endAt: startAt + 30 * 60_000, energyKwh: '1.0250', amountYuan: '1.2300',
    modelCode: '1001', clockOffsetMs: 0, retryCount: 0, ...values,
  }
}
