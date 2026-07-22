import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import PileSidebar from '../../src/renderer/src/components/PileSidebar.vue'
import PileHeader from '../../src/renderer/src/components/PileHeader.vue'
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

  it('forwards fresh snapshots to the global selection store so the inspector can refresh by revision', () => {
    const globalSelection = {
      selectPile: vi.fn(),
      mergeSnapshot: vi.fn(),
    }
    const store = createPilesStore({} as never, globalSelection)

    store.consumeSnapshot({ revision: 7, piles: [
      { pileCode: '10000000000001', pileType: 'AC', status: 'RUNNING', gunCount: 1 },
    ] })

    expect(globalSelection.mergeSnapshot).toHaveBeenCalledWith({
      revision: 7,
      piles: [{ id: '10000000000001' }],
    })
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

  it('keeps multi-selection separate from detail selection and batches all eligible piles', async () => {
    const api = {
      batchStart: vi.fn(async () => success('batchStart', {})),
      getSnapshot: vi.fn(async () => success('getSnapshot', { revision: 1, piles: [] })),
    }
    const store = createPilesStore(api as never)
    store.consumeSnapshot({ revision: 1, piles: [
      { pileCode: '10000000000001', status: 'STOPPED' },
      { pileCode: '20000000000002', status: 'STOPPED' },
      { pileCode: '30000000000003', status: 'RUNNING' },
    ] })
    store.togglePileSelection('10000000000001', true)
    store.togglePileSelection('20000000000002', true)
    store.togglePileSelection('30000000000003', true)
    store.selectPile('20000000000002')
    expect(store.selectedPileCodes).toEqual(['10000000000001', '20000000000002', '30000000000003'])
    expect(store.batchStartDisabledReason).toBe('已自动排除 1 台非停止状态充电桩')
    await store.batchStartSelected()
    expect(api.batchStart).toHaveBeenCalledWith({ pileIds: ['10000000000001', '20000000000002'] })
  })

  it('disables batch actions when none of the selected piles are eligible', async () => {
    const api = { batchStart: vi.fn(async () => success('batchStart', {})) }
    const store = createPilesStore(api as never)
    store.consumeSnapshot({ revision: 1, piles: [{ pileCode: '10000000000001', status: 'RUNNING' }] })
    store.togglePileSelection('10000000000001', true)
    const wrapper = mount(PileHeader, { props: { store }, global: { plugins: [ElementPlus] } })
    const button = wrapper.findAll('button').find((candidate) => candidate.text().includes('批量启动'))
    expect(button?.attributes('disabled')).toBeDefined()
    await button?.trigger('click')
    expect(api.batchStart).not.toHaveBeenCalled()
    expect(store.batchStartDisabledReason).toBe('所选充电桩均非停止状态')
  })
})
