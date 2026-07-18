import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import PileSidebar from '../../src/renderer/src/components/PileSidebar.vue'
import { createPilesStore } from '../../src/renderer/src/stores/piles'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })

describe('pile management sidebar', () => {
  it('filters readable pile labels and reports connection and login counts', async () => {
    const store = createPilesStore({} as never)
    store.consumeSnapshot({ revision: 1, piles: [
      { pileCode: '10000000000001', pileType: 'DC', status: 'RUNNING', connected: true, loggedIn: true, guns: [{ gunCode: '01' }] },
      { pileCode: '20000000000002', pileType: 'AC', status: 'STOPPED', connected: false, loggedIn: false, guns: [{ gunCode: '01' }, { gunCode: '02' }] },
    ] })
    const wrapper = mount(PileSidebar, { props: { store }, global: { plugins: [ElementPlus] } })
    expect(wrapper.text()).toContain('已连接 1/2')
    expect(wrapper.text()).toContain('已登录 1/2')
    expect(wrapper.text()).toContain('直流桩 10000000000001')
    await wrapper.find('input[aria-label="搜索充电桩"]').setValue('2000')
    expect(wrapper.text()).not.toContain('10000000000001')
    expect(wrapper.text()).toContain('交流桩 20000000000002')
  })

  it('does not mutate piles until a newer snapshot arrives after an action', async () => {
    let revision = 1
    const api = {
      pileDelete: vi.fn(async () => success('pileDelete', true)),
      getSnapshot: vi.fn(async () => success('getSnapshot', { revision, piles: [{ pileCode: '10000000000001', status: 'STOPPED' }] })),
    }
    const store = createPilesStore(api as never)
    store.consumeSnapshot({ revision, piles: [{ pileCode: '10000000000001', status: 'STOPPED' }] })
    await store.deletePile('10000000000001')
    expect(store.piles).toHaveLength(1)
    revision = 2
    api.getSnapshot.mockResolvedValueOnce(success('getSnapshot', { revision, piles: [] }))
    await store.refresh()
    expect(store.piles).toHaveLength(0)
  })

  it('enforces capacity and exposes stable Chinese disabled reasons', () => {
    const store = createPilesStore({} as never)
    store.consumeSnapshot({ revision: 1, piles: Array.from({ length: 10 }, (_, index) => ({ pileCode: String(index + 1).padStart(14, '0'), status: 'RUNNING' })) })
    expect(store.createDisabledReason).toBe('最多可配置 10 台充电桩')
    expect(store.deleteDisabledReason(store.piles[0])).toBe('请先停止充电桩再删除')
  })
})
