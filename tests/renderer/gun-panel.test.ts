import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus, { ElDropdown, ElDropdownItem } from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import GunGrid from '../../src/renderer/src/components/GunGrid.vue'
import GunPanel from '../../src/renderer/src/components/GunPanel.vue'
import { createDrawersStore } from '../../src/renderer/src/stores/drawers'
import { createGunsStore } from '../../src/renderer/src/stores/guns'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1' as const, operation, ok: true as const, value })
const baseGun = {
  gunCode: '01', phase: 'charging', orderStatus: 'active', atHome: false, pluggedIn: true, startSource: 'remote',
  transactionId: '12345678901234567890123456789012', voltageV: '750.0', currentA: '120.0', powerKw: '90.000',
  socPercent: 63, chargedEnergyKwh: '12.3456', lossEnergyKwh: '0.1234', amountYuan: '18.7654',
  gunTemperatureCelsius: 31, batteryMaxTemperatureCelsius: 36, elapsedMinutes: 42, remainingMinutes: 18,
  faults: ['模块告警'], reportedAt: '2026-07-20T09:00:00.000Z',
}

function snapshot(pileType: 'AC' | 'DC' = 'DC', gun: Record<string, unknown> = baseGun, revision = 1) {
  return { revision, piles: [{ id: '12345678901234', pileCode: '12345678901234', pileType, status: 'RUNNING', guns: [gun] }] }
}

describe('gun operation panels', () => {
  it('does not reject when the preload bridge is unavailable during shell mounting', async () => {
    const original = window.ykc
    Object.defineProperty(window, 'ykc', { value: undefined, configurable: true, writable: true })
    try {
      await expect(createGunsStore().refresh()).resolves.toBe(false)
    } finally {
      Object.defineProperty(window, 'ykc', { value: original, configurable: true, writable: true })
    }
  })

  it('routes every physical, fault and pile action through named bridge methods without optimistic state', async () => {
    const operations = ['take', 'return', 'plug', 'unplug', 'localStop', 'emergencyStop', 'reset', 'clearFault', 'deviceFault', 'pileDisconnect', 'pileRecover', 'pileRestart'] as const
    const api = Object.fromEntries(operations.map((operation) => [operation, vi.fn(async () => success(operation, { accepted: true, status: 'accepted' }))]))
    Object.assign(api, { getSnapshot: vi.fn(async () => success('getSnapshot', snapshot())) })
    const store = createGunsStore(api as never)
    store.consumeSnapshot(snapshot())

    for (const operation of ['take', 'return', 'plug', 'unplug', 'localStop', 'emergencyStop', 'reset', 'clearFault'] as const) await store.runGunAction(operation, '12345678901234', '01')
    for (const fault of ['device', 'module', 'temperature', 'lock'] as const) await store.injectDeviceFault('12345678901234', '01', fault)
    for (const operation of ['pileDisconnect', 'pileRecover', 'pileRestart'] as const) await store.runPileAction(operation, '12345678901234')

    const target = { pileId: '12345678901234', gunId: '01' }
    for (const operation of ['take', 'return', 'plug', 'unplug', 'localStop', 'emergencyStop', 'reset', 'clearFault'] as const) expect(api[operation]).toHaveBeenCalledWith(target)
    for (const fault of ['device', 'module', 'temperature', 'lock']) expect(api.deviceFault).toHaveBeenCalledWith({ ...target, fault })
    for (const operation of ['pileDisconnect', 'pileRecover', 'pileRestart'] as const) expect(api[operation]).toHaveBeenCalledWith({ pileId: '12345678901234' })
    expect(store.gunsForPile('12345678901234')[0]).toMatchObject({ phase: 'charging', atHome: false, pluggedIn: true })
  })

  it('renders at-home and plugged-in independently, keeps remote start read-only and uses main disabled reasons', () => {
    const store = createGunsStore({} as never)
    store.consumeSnapshot(snapshot('DC', { ...baseGun, atHome: true, pluggedIn: true, emergencyStopped: true, actions: { take: { enabled: false, reason: '主进程：充电枪已经取出' }, startByCard: { enabled: false, reason: '主进程：卡启动不可用' } } }))
    const gun = store.gunsForPile('12345678901234')[0]!
    const drawers = createDrawersStore()
    const wrapper = mount(GunPanel, { props: { pileCode: '12345678901234', pileType: 'DC', gun, store, drawers }, global: { plugins: [ElementPlus] } })
    expect(wrapper.text()).toContain('已归位')
    expect(wrapper.text()).toContain('已插车')
    expect(wrapper.text()).toContain('急停中')
    expect(wrapper.text()).toContain('平台远程启动')
    expect(wrapper.find('[aria-label="平台远程启动"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="切换功率档位"]').exists()).toBe(false)
    const take = wrapper.find('[aria-label="取枪"]')
    expect(take.attributes('disabled')).toBeDefined()
    expect(take.attributes('title')).toBe('主进程：充电枪已经取出')
    expect(wrapper.find('[aria-label="在线刷卡启动"]').attributes('disabled')).toBeDefined()
  })

  it('opens scenario and fault drawers through the shared drawer store', async () => {
    const store = createGunsStore({} as never)
    store.consumeSnapshot(snapshot())
    const drawers = createDrawersStore()
    const wrapper = mount(GunPanel, { props: { pileCode: '12345678901234', pileType: 'DC', gun: store.gunsForPile('12345678901234')[0]!, store, drawers }, global: { plugins: [ElementPlus] } })
    await wrapper.find('[aria-label="打开场景控制"]').trigger('click')
    expect(drawers.current).toEqual({ kind: 'scenario', target: '12345678901234:01' })
    await wrapper.find('[aria-label="打开故障注入"]').trigger('click')
    expect(drawers.current).toEqual({ kind: 'fault', target: '12345678901234:01' })
    await wrapper.setProps({ pileCode: '99999999999999' })
    await wrapper.find('[aria-label="打开场景控制"]').trigger('click')
    expect(drawers.current).toEqual({ kind: 'scenario', target: '99999999999999:01' })
  })

  it('renders all stable metrics, AC protocol placeholders and a fixed non-resizing grid', () => {
    const dcStore = createGunsStore({} as never); dcStore.consumeSnapshot(snapshot())
    const dc = mount(GunPanel, { props: { pileCode: '12345678901234', pileType: 'DC', gun: dcStore.gunsForPile('12345678901234')[0]!, store: dcStore }, global: { plugins: [ElementPlus] } })
    for (const value of ['订单：进行中', '750.0 V', '120.0 A', '90.000 kW', '63 %', '12.3456 kWh', '0.1234 kWh', '18.7654 元', '31 °C', '36 °C', '42 分钟', '18 分钟', '模块告警', '最近上报：2026-07-20 17:00:00']) expect(dc.text()).toContain(value)
    expect(dc.find('[data-testid="transaction-id"]').attributes('title')).toBe(baseGun.transactionId)

    const acStore = createGunsStore({} as never); acStore.consumeSnapshot(snapshot('AC'))
    const ac = mount(GunGrid, { props: { store: acStore, pileCode: '12345678901234' }, global: { plugins: [ElementPlus] } })
    expect(ac.find('[data-testid="gun-grid"]').classes()).toContain('stable-gun-grid')
    for (const metric of ['soc', 'battery-temperature', 'remaining-time']) expect(ac.find(`[data-metric="${metric}"]`).text()).toContain('--（协议置零）')
    expect(ac.find('[data-metric="gun-temperature"]').text()).toContain('31 °C')
  })

  it('renders two-wheel ports with protocol units and without automotive controls', () => {
    const store = createGunsStore({} as never)
    store.consumeSnapshot({ revision: 1, piles: [{ id: '12345678901234', pileCode: '12345678901234', pileType: 'AC', protocolFamily: 'TWO_WHEEL', status: 'RUNNING', guns: [{ portNo: 2, phase: 'charging', status: 1, orderNo: '2026091708000201', startSource: 'local', gear: 3, remainingMinutes: 4, remainingSeconds: 5, elapsedMinutes: 6, elapsedSeconds: 7, chargedEnergy: 1234, instantaneousPower: 250, amount: 678, faults: [] }] }] })
    const gun = store.gunsForPile('12345678901234')[0]!
    const wrapper = mount(GunPanel, { props: { pileCode: '12345678901234', pileType: 'AC', protocolFamily: 'TWO_WHEEL', gun, store }, global: { plugins: [ElementPlus] } })

    expect(wrapper.text()).toContain('两轮端口 02')
    for (const value of ['本地启动', '4 分 5 秒', '6 分 7 秒', '1.234 kWh', '25.0 W', '6.78 元', '3 档']) expect(wrapper.text()).toContain(value)
    expect(wrapper.find('[aria-label="取枪"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="VIN 启动"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="打开场景控制"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="本地启动"]').exists()).toBe(true)
    expect(wrapper.find('[data-metric="soc"]').exists()).toBe(false)
  })

  it('shows the time of the latest platform response on a two-wheel port', async () => {
    const pileCode = '1234567890123456'
    const twoWheelSnapshot = (revision: number, reportedAt?: string) => ({ revision, piles: [{
      pileCode, pileType: 'AC', protocolFamily: 'TWO_WHEEL', status: 'RUNNING',
      guns: [{ portNo: 3, status: 1, at: '2026-12-18T06:45:50.000Z', reportedAt }],
    }] })
    const store = createGunsStore({})
    store.consumeSnapshot(twoWheelSnapshot(1))
    const wrapper = mount(GunGrid, { props: { store, pileCode }, global: { plugins: [ElementPlus] } })
    try {
      expect(wrapper.get('footer').text()).toBe('最近响应：--')

      store.consumeSnapshot(twoWheelSnapshot(2, '2026-12-18T06:45:49.718Z'))
      await wrapper.vm.$nextTick()

      expect(wrapper.get('footer').text()).toBe('最近响应：2026-12-18 14:45:49')
    } finally {
      wrapper.unmount()
    }
  })

  it('shows the order on the matching two-wheel port until settlement is confirmed', async () => {
    const pileCode = '1234567890123456'
    const orderNo = '2026121808000201'
    const idlePort = { phase: 'idle', status: 0, orderNo: '0000000000000000' }
    const twoWheelSnapshot = (revision: number, port: Record<string, unknown>) => ({ revision, piles: [{
      pileCode, pileType: 'AC', protocolFamily: 'TWO_WHEEL', status: 'RUNNING',
      guns: [{ portNo: 1, ...idlePort }, { portNo: 3, ...port }],
    }] })
    const store = createGunsStore({})
    store.consumeSnapshot(twoWheelSnapshot(1, idlePort))
    const wrapper = mount(GunGrid, { props: { store, pileCode }, global: { plugins: [ElementPlus] } })
    try {
      const [idle, port] = wrapper.findAllComponents(GunPanel)
      expect(port.get('.transaction-line').text()).toContain('订单：暂无订单')

      store.consumeSnapshot(twoWheelSnapshot(2, { phase: 'charging', status: 1, orderNo, startSource: 'remote' }))
      await wrapper.vm.$nextTick()

      expect(idle.get('.transaction-line').text()).toContain('订单：暂无订单')
      expect(port.text()).toContain('充电中')
      expect(port.get('.transaction-line').text()).toContain('启动方式：平台远程启动')
      expect(port.get('[data-testid="transaction-id"]').text()).toBe(orderNo)
      expect(port.get('.transaction-line').text()).toContain('订单：进行中')

      store.consumeSnapshot(twoWheelSnapshot(3, { phase: 'settlement-pending', status: 0, orderNo, startSource: 'remote' }))
      await wrapper.vm.$nextTick()

      expect(port.get('.transaction-line').text()).toContain('订单：待确认')
      expect(port.get('[data-testid="transaction-id"]').text()).toBe(orderNo)

      store.consumeSnapshot(twoWheelSnapshot(4, idlePort))
      await wrapper.vm.$nextTick()

      expect(port.get('.transaction-line').text()).toContain('订单：暂无订单')
      expect(port.get('[data-testid="transaction-id"]').text()).toBe('暂无流水号')
    } finally {
      wrapper.unmount()
    }
  })

  it('does not treat the all-zero two-wheel order number as an order', () => {
    const pileCode = '1234567890123456'
    const store = createGunsStore({})
    store.consumeSnapshot({ revision: 1, piles: [{
      pileCode, pileType: 'AC', protocolFamily: 'TWO_WHEEL', status: 'RUNNING',
      guns: [{ portNo: 3, status: 1, orderNo: '0000000000000000', instantaneousPower: 5000 }],
    }] })

    const [port] = store.gunsForPile(pileCode)
    expect(port?.phase).toBe('charging')
    expect(port?.orderStatus).toBeUndefined()
    expect(port?.transactionId).toBeUndefined()
  })

  it('switches the charging port to a configured gear and displays the confirmed power', async () => {
    const pileCode = '1234567890123456'
    const twoWheelSnapshot = (revision: number, gear: number, instantaneousPower: number) => ({ revision, piles: [{
      pileCode, pileType: 'AC', protocolFamily: 'TWO_WHEEL', status: 'RUNNING', activeGearPower: [900, 1800, 2455, 3605, 4100],
      guns: [
        { portNo: 1, phase: 'idle', gear: 1, instantaneousPower: 0 },
        { portNo: 3, phase: 'charging', orderNo: '2026121016320443', gear, instantaneousPower, chargedEnergy: 50 },
      ],
    }] })
    const setTwoWheelGear = vi.fn(async () => success('setTwoWheelGear', { accepted: true }))
    const store = createGunsStore({ setTwoWheelGear, getSnapshot: async () => success('getSnapshot', twoWheelSnapshot(2, 4, 3605)) })
    store.consumeSnapshot(twoWheelSnapshot(1, 1, 900))
    const wrapper = mount(GunGrid, { props: { store, pileCode }, global: { plugins: [ElementPlus] }, attachTo: document.body })
    try {
      const [idle, charging] = wrapper.findAllComponents(GunPanel)
      const selector = 'button[aria-label="切换功率档位"]'
      expect(idle.get(selector).attributes('disabled')).toBeDefined()
      expect(charging.get(selector).attributes('disabled')).toBeUndefined()
      await charging.get(selector).trigger('click')
      const dropdown = charging.findAllComponents(ElDropdown).find((item) => item.find(selector).exists())!
      const options = dropdown.findAllComponents(ElDropdownItem)
      expect(options.map((option) => option.text())).toEqual(['1 档 · 90 W（当前）', '2 档 · 180 W', '3 档 · 245.5 W', '4 档 · 360.5 W', '5 档 · 410 W'])
      expect(options[0].props('disabled')).toBe(true)
      await options[3].get('li').trigger('click')
      await flushPromises()

      expect(setTwoWheelGear).toHaveBeenCalledExactlyOnceWith({ pileId: pileCode, gunId: '03', gear: 4 })
      expect(charging.text()).toContain('360.5 W')
      expect(charging.text()).toContain('0.050 kWh')
      expect(idle.text()).toContain('0.0 W')
    } finally {
      wrapper.unmount()
    }
  })

  it('forwards fresh gun snapshots to the global selection store so the inspector refreshes with workbench updates', () => {
    const globalSelection = { mergeSnapshot: vi.fn() }
    const store = createGunsStore({} as never, globalSelection)

    store.consumeSnapshot(snapshot('AC', baseGun, 9))

    expect(globalSelection.mergeSnapshot).toHaveBeenCalledWith({
      revision: 9,
      piles: [{ id: '12345678901234' }],
    })
  })

  it('refreshes start method, order status and charging metrics from live snapshots', async () => {
    let live: ((event: unknown) => void) | undefined
    const idleGun = { gunCode: '01', phase: 'idle', atHome: false, pluggedIn: true }
    const api = {
      getSnapshot: vi.fn(async () => success('getSnapshot', snapshot('AC', idleGun))),
      subscribe: vi.fn(async (_request: unknown, callback?: (event: unknown) => void) => {
        live = callback
        return success('subscribe', { subscriptionId: 'guns-live' })
      }),
      unsubscribe: vi.fn(async () => success('unsubscribe', {})),
    }
    const store = createGunsStore(api as never)
    const wrapper = mount(GunGrid, { props: { store, pileCode: '12345678901234' }, global: { plugins: [ElementPlus] } })
    await flushPromises()

    expect(wrapper.text()).toContain('启动方式：未启动')
    expect(wrapper.text()).toContain('订单：暂无订单')

    live?.({ snapshot: { ...snapshot('AC', {
      ...baseGun,
      transactionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      voltageV: undefined,
      currentA: undefined,
      powerKw: undefined,
      outputVoltageTenths: 2200,
      outputCurrentTenths: 320,
      effectivePowerWatts: '7040',
      reportedAt: '2026-07-21T06:13:49.718Z',
    }), revision: 2 } })
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('充电中')
    expect(wrapper.text()).toContain('启动方式：平台远程启动')
    expect(wrapper.text()).toContain('订单：进行中')
    expect(wrapper.text()).toContain('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    expect(wrapper.text()).toContain('220.0 V')
    expect(wrapper.text()).toContain('32.0 A')
    expect(wrapper.text()).toContain('7.040 kW')
    expect(wrapper.text()).toContain('最近上报：2026-07-21 14:13:49')

    live?.({ snapshot: snapshot('AC', idleGun, 3) })
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('启动方式：未启动')
    expect(wrapper.text()).toContain('订单：暂无订单')
    await store.stopLive()
    expect(api.unsubscribe).toHaveBeenCalledWith({ subscriptionId: 'guns-live' })
  })
  it("opens the per-gun QR dialog, previews the link, and persists only the selected gun mapping", async () => {
    const store = createGunsStore({} as never)
    store.consumeSnapshot(snapshot("DC", { ...baseGun, qrCodeLink: "https://example.com/charge/01" }))
    const pileConfig = {
      gunQrCodeLinks: {
        "01": "https://example.com/charge/01",
        "02": "https://example.com/charge/02",
      },
    }
    const updatePile = vi.fn(async () => ({}))
    const piles = {
      piles: [{ pileCode: "12345678901234", config: pileConfig }],
      updatePile,
      error: "",
    }
    const wrapper = mount(GunPanel, {
      props: {
        pileCode: "12345678901234",
        pileType: "DC",
        gun: store.gunsForPile("12345678901234")[0]!,
        store,
        piles: piles as never,
      },
      global: { plugins: [ElementPlus] },
    })

    await wrapper.find(".qr-code-button").trigger("click")
    const input = wrapper.find('input')
    expect(input.exists()).toBe(true)
    await input.setValue("https://example.com/charge/01?source=panel")
    await vi.waitFor(() => expect(wrapper.find('.qr-preview img').exists()).toBe(true))
    await wrapper.find('[data-testid="qr-code-save"]').trigger("click")

    expect(updatePile).toHaveBeenCalledWith("12345678901234", {
      gunQrCodeLinks: {
        "01": "https://example.com/charge/01?source=panel",
        "02": "https://example.com/charge/02",
      },
    })
  })

  it("removes a gun QR mapping when its link is cleared", async () => {
    const store = createGunsStore({} as never)
    store.consumeSnapshot(snapshot("DC", { ...baseGun, qrCodeLink: "https://example.com/charge/01" }))
    const updatePile = vi.fn(async () => ({}))
    const piles = {
      piles: [{ pileCode: "12345678901234", config: { gunQrCodeLinks: { "01": "https://example.com/charge/01", "02": "https://example.com/charge/02" } } }],
      updatePile,
      error: "",
    }
    const wrapper = mount(GunPanel, {
      props: {
        pileCode: "12345678901234",
        pileType: "DC",
        gun: store.gunsForPile("12345678901234")[0]!,
        store,
        piles: piles as never,
      },
      global: { plugins: [ElementPlus] },
    })

    await wrapper.find(".qr-code-button").trigger("click")
    await wrapper.find('input').setValue("")
    await wrapper.find('[data-testid="qr-code-save"]').trigger("click")

    expect(updatePile).toHaveBeenCalledWith("12345678901234", {
      gunQrCodeLinks: { "02": "https://example.com/charge/02" },
    })
  })
  it("edits a gun name without changing its gun code or QR mapping", async () => {
    const store = createGunsStore({} as never)
    store.consumeSnapshot(snapshot("DC", { ...baseGun, displayName: "旧名称", qrCodeLink: "https://example.com/charge/01" }))
    const pileConfig = {
      gunQrCodeLinks: { "01": "https://example.com/charge/01", "02": "https://example.com/charge/02" },
      gunDisplayNames: { "01": "旧名称", "02": "二号枪" },
    }
    const updatePile = vi.fn(async (_pileCode: string, patch: Record<string, unknown>) => {
      Object.assign(pileConfig, patch)
      return {}
    })
    const piles = {
      piles: [{ pileCode: "12345678901234", config: pileConfig }],
      updatePile,
      error: "",
    }
    const wrapper = mount(GunPanel, {
      props: {
        pileCode: "12345678901234",
        pileType: "DC",
        gun: store.gunsForPile("12345678901234")[0]!,
        store,
        piles: piles as never,
      },
      global: { plugins: [ElementPlus] },
    })

    expect(wrapper.text()).toContain("旧名称")
    expect(wrapper.text()).toContain("直流 01 枪")
    await wrapper.find('[aria-label="设置枪名称"]').trigger("click")
    const input = wrapper.find('input[aria-label="枪名称"]')
    expect(input.exists()).toBe(true)
    await input.setValue(" 一号快充枪 ")
    await wrapper.find('[data-testid="gun-name-save"]').trigger("click")

    expect(updatePile).toHaveBeenCalledWith("12345678901234", {
      gunDisplayNames: { "01": "一号快充枪", "02": "二号枪" },
    })
    expect(pileConfig.gunQrCodeLinks).toEqual({
      "01": "https://example.com/charge/01",
      "02": "https://example.com/charge/02",
    })
    expect(store.gunsForPile("12345678901234")[0]?.gunCode).toBe("01")
  })

  it("removes only the selected gun name when the field is cleared", async () => {
    const store = createGunsStore({} as never)
    store.consumeSnapshot(snapshot("DC", { ...baseGun, displayName: "一号枪" }))
    const updatePile = vi.fn(async () => ({}))
    const piles = {
      piles: [{
        pileCode: "12345678901234",
        config: { gunDisplayNames: { "01": "一号枪", "02": "二号枪" } },
      }],
      updatePile,
      error: "",
    }
    const wrapper = mount(GunPanel, {
      props: {
        pileCode: "12345678901234",
        pileType: "DC",
        gun: store.gunsForPile("12345678901234")[0]!,
        store,
        piles: piles as never,
      },
      global: { plugins: [ElementPlus] },
    })

    await wrapper.find('[aria-label="设置枪名称"]').trigger("click")
    await wrapper.find('input[aria-label="枪名称"]').setValue("")
    await wrapper.find('[data-testid="gun-name-save"]').trigger("click")

    expect(updatePile).toHaveBeenCalledWith("12345678901234", {
      gunDisplayNames: { "02": "二号枪" },
    })
  })

})
