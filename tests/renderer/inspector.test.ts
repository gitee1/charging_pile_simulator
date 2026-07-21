import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

import InspectorPanel from '../../src/renderer/src/components/InspectorPanel.vue'
import { createDetailsStore } from '../../src/renderer/src/stores/details'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })

describe('detail inspector', () => {
  it('normalizes local and effective billing, power, clock, balance and bounded history', () => {
    const store = createDetailsStore({} as never)
    store.setInspector({
      pileCode: '12345678901234', gunCode: '01', localModelCode: '1001', effectiveModelCode: '2002',
      activeOrder: { orderId: 'ORDER-01', modelCode: '1001', clockOffsetMs: 60000, ratedPowerKw: '120.000' },
      workAllowed: false, ratedPowerPercent: 80, effectivePowerCapKw: '96.000', effectiveClock: Date.parse('2026-07-20T02:00:00.000Z'),
      balances: [{ card: '0011223344556677', balanceCents: '12345' }],
      history: Array.from({ length: 25 }, (_, index) => ({ at: Date.parse(`2026-07-20T02:${String(index).padStart(2, '0')}:00.000Z`), summary: `设置 ${index}` })),
    })

    expect(store.inspector?.history).toHaveLength(20)
    expect(store.inspector?.balances[0]?.balanceYuan).toBe('123.45')
    const wrapper = mount(InspectorPanel, { props: { store }, global: { plugins: [ElementPlus] } })
    for (const text of ['本地模型 1001', '平台生效 2002', '当前订单 ORDER-01', '禁止充电', '额定功率 80%', '有效上限 96.000 kW', '123.45 元', '2026-07-20 10:00:00']) expect(wrapper.text()).toContain(text)
    expect(wrapper.text()).not.toContain(String(Date.parse('2026-07-20T02:24:00.000Z')))
    expect(wrapper.text()).not.toContain('0011223344556677')
  })

  it('loads inspector details through named pile operations', async () => {
    const effectiveBillingQuery = vi.fn(async () => success('effectiveBillingQuery', { localModelCode: '1001', effectiveModelCode: '2002' }))
    const platformQuery = vi.fn(async () => success('platformQuery', { workAllowed: true, ratedPowerPercent: 100, balances: [] }))
    const store = createDetailsStore({ effectiveBillingQuery, platformQuery } as never)
    await store.loadInspector('12345678901234')
    expect(effectiveBillingQuery).toHaveBeenCalledWith({ pileId: '12345678901234' })
    expect(platformQuery).toHaveBeenCalledWith({ pileId: '12345678901234' })
    expect(store.inspector).toMatchObject({ pileCode: '12345678901234', localModelCode: '1001', effectiveModelCode: '2002', workAllowed: true })
  })

  it('follows the globally selected pile without exposing a sibling event API', async () => {
    const effectiveBillingQuery = vi.fn(async () => success('effectiveBillingQuery', { localModelCode: '1001' }))
    const platformQuery = vi.fn(async () => success('platformQuery', { workAllowed: true }))
    const store = createDetailsStore({ effectiveBillingQuery, platformQuery } as never)
    const selection = reactive({ selectedPileId: '12345678901234' as string | null })
    mount(InspectorPanel, { props: { store, selection }, global: { plugins: [ElementPlus] } })
    await vi.waitFor(() => expect(platformQuery).toHaveBeenCalledWith({ pileId: '12345678901234' }))
    selection.selectedPileId = '00000000000002'
    await vi.waitFor(() => expect(effectiveBillingQuery).toHaveBeenCalledWith({ pileId: '00000000000002' }))
  })
})
