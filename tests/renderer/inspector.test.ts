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
      billingModel: {
        modelCode: '2002',
        sharpElectricityRate: '12345',
        sharpServiceRate: '23456',
        peakElectricityRate: '34567',
        peakServiceRate: '45678',
        flatElectricityRate: '56789',
        flatServiceRate: '67890',
        valleyElectricityRate: '78901',
        valleyServiceRate: '89012',
        lossPercent: 5,
        periods: Array.from({ length: 48 }, (_, index) => index % 4),
      },
      activeOrder: { orderId: 'ORDER-01', modelCode: '1001', clockOffsetMs: 60000, ratedPowerKw: '120.000' },
      workAllowed: false, ratedPowerPercent: 80, effectivePowerCapKw: '96.000', effectiveClock: Date.parse('2026-07-20T02:00:00.000Z'),
      balances: [{ card: '0011223344556677', balanceCents: '12345' }],
      history: Array.from({ length: 25 }, (_, index) => ({ at: Date.parse(`2026-07-20T02:${String(index).padStart(2, '0')}:00.000Z`), summary: `设置 ${index}` })),
    })

    expect(store.inspector?.history).toHaveLength(20)
    expect(store.inspector?.balances[0]?.balanceYuan).toBe('123.45')
    const wrapper = mount(InspectorPanel, { props: { store }, global: { plugins: [ElementPlus] } })
    for (const text of ['本地模型 1001', '平台生效 2002', '当前订单 ORDER-01', '禁止充电', '额定功率 80%', '有效上限 96.000 kW', '123.45 元', '2026-07-20 10:00:00']) expect(wrapper.text()).toContain(text)
    for (const text of ['尖电费', '0.12345 元/kWh', '峰服务费', '0.45678 元/kWh', '谷服务费', '0.89012 元/kWh', '损耗率 5%', '00:00', '23:30', '尖', '峰', '平', '谷']) expect(wrapper.text()).toContain(text)
    expect(wrapper.text()).not.toContain(String(Date.parse('2026-07-20T02:24:00.000Z')))
    expect(wrapper.text()).not.toContain('0011223344556677')
  })

  it('distinguishes an actual zero-offset sync from no sync and hides automotive downlinks for two-wheel piles', async () => {
    const store = createDetailsStore({} as never)
    const pileCode = '12345678901234'
    store.setInspector({ pileCode, protocolFamily: 'V16' })
    const wrapper = mount(InspectorPanel, { props: { store }, global: { plugins: [ElementPlus] } })
    expect(wrapper.get('[data-testid="platform-downlinks"]').text()).toContain('未收到对时')
    expect(wrapper.get('[data-testid="platform-downlinks"]').text()).toContain('未收到平台二维码')

    const receivedAt = new Date(2026, 6, 20, 10).getTime()
    store.setInspector({
      pileCode, protocolFamily: 'V16', powerPercent: 70,
      lastTimeSync: { platformTimeMs: receivedAt, receivedAt, offsetMs: 0 },
      qrCode: { qrType: 0, receivedAt, prefix: 'https://qr.example.test/?no=' },
      history: [{ frameType: 0x56, receivedAt, result: 'applied' }, { frameType: 0xf0, receivedAt, result: 'failure' }],
    })
    await wrapper.vm.$nextTick()
    const downlinks = wrapper.get('[data-testid="platform-downlinks"]').text()
    for (const label of ['平台对时', '2026-07-20 10:00:00', '相对本机 0 ms', '整桩共用', '在枪卡片查看']) expect(downlinks).toContain(label)
    expect(downlinks).not.toContain('qr.example.test')
    expect(wrapper.text()).toContain('额定功率 70%')
    expect(wrapper.text()).toContain('平台对时 · 已生效')
    expect(wrapper.text()).toContain('二维码下发 · 未生效')

    store.setInspector({ pileCode, protocolFamily: 'TWO_WHEEL' })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="platform-downlinks"]').exists()).toBe(false)
  })

  it('loads inspector details through named pile operations', async () => {
    const effectiveBillingQuery = vi.fn(async () => success('effectiveBillingQuery', {
      localModelCode: '1001',
      effectiveModelCode: '2002',
      billingModel: {
        modelCode: '2002',
        sharpElectricityRate: '12345',
        sharpServiceRate: '23456',
        peakElectricityRate: '34567',
        peakServiceRate: '45678',
        flatElectricityRate: '56789',
        flatServiceRate: '67890',
        valleyElectricityRate: '78901',
        valleyServiceRate: '89012',
        lossPercent: 5,
        periods: Array(48).fill(2),
      },
    }))
    const platformQuery = vi.fn(async () => success('platformQuery', { workAllowed: true, ratedPowerPercent: 100, balances: [] }))
    const store = createDetailsStore({ effectiveBillingQuery, platformQuery } as never)
    await store.loadInspector('12345678901234')
    expect(effectiveBillingQuery).toHaveBeenCalledWith({ pileId: '12345678901234' })
    expect(platformQuery).toHaveBeenCalledWith({ pileId: '12345678901234' })
    expect(store.inspector).toMatchObject({ pileCode: '12345678901234', localModelCode: '1001', effectiveModelCode: '2002', workAllowed: true, billingModel: { modelCode: '2002', periods: Array(48).fill(2) } })
  })

  it('follows the globally selected pile without exposing a sibling event API', async () => {
    const effectiveBillingQuery = vi.fn(async () => success('effectiveBillingQuery', { localModelCode: '1001' }))
    const platformQuery = vi.fn(async () => success('platformQuery', { workAllowed: true }))
    const store = createDetailsStore({ effectiveBillingQuery, platformQuery } as never)
    const selection = reactive({ selectedPileId: '12345678901234' as string | null, revision: 1 })
    mount(InspectorPanel, { props: { store, selection }, global: { plugins: [ElementPlus] } })
    await vi.waitFor(() => expect(platformQuery).toHaveBeenCalledWith({ pileId: '12345678901234' }))
    selection.revision = 2
    await vi.waitFor(() => expect(effectiveBillingQuery).toHaveBeenCalledTimes(2))
    selection.selectedPileId = '00000000000002'
    await vi.waitFor(() => expect(effectiveBillingQuery).toHaveBeenCalledWith({ pileId: '00000000000002' }))
  })

  it('keeps the newest inspector refresh when an older request resolves later', async () => {
    let releaseFirstBilling!: (value: ReturnType<typeof success>) => void
    let releaseFirstPlatform!: (value: ReturnType<typeof success>) => void
    const firstBilling = new Promise<ReturnType<typeof success>>((resolve) => { releaseFirstBilling = resolve })
    const firstPlatform = new Promise<ReturnType<typeof success>>((resolve) => { releaseFirstPlatform = resolve })
    const effectiveBillingQuery = vi.fn()
      .mockReturnValueOnce(firstBilling)
      .mockResolvedValueOnce(success('effectiveBillingQuery', { localModelCode: 'new', effectiveModelCode: 'new' }))
    const platformQuery = vi.fn()
      .mockReturnValueOnce(firstPlatform)
      .mockResolvedValueOnce(success('platformQuery', { workAllowed: false }))
    const store = createDetailsStore({ effectiveBillingQuery, platformQuery } as never)

    const stale = store.loadInspector('12345678901234')
    const fresh = store.loadInspector('12345678901234')
    await fresh
    expect(store.inspector).toMatchObject({ localModelCode: 'new', effectiveModelCode: 'new', workAllowed: false })

    releaseFirstBilling(success('effectiveBillingQuery', { localModelCode: 'old', effectiveModelCode: 'old' }))
    releaseFirstPlatform(success('platformQuery', { workAllowed: true }))
    await stale

    expect(store.inspector).toMatchObject({ localModelCode: 'new', effectiveModelCode: 'new', workAllowed: false })
  })
})
