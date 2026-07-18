import { describe, expect, it, vi } from 'vitest'

import { createAppStore } from '../../src/renderer/src/stores/app'
import { createDrawersStore } from '../../src/renderer/src/stores/drawers'

describe('renderer app store', () => {
  it('subscribes once, unsubscribes, drops stale revisions, and preserves selected pile', async () => {
    const onSnapshot = vi.fn()
    const ykc = { bootstrap: vi.fn(async () => ({ ok: true, value: { snapshot: { revision: 1, piles: [{ id: 'pile-1' }] } } })), getSnapshot: vi.fn(async () => ({ ok: true, value: { revision: 1, piles: [{ id: 'pile-1' }] } })), subscribe: vi.fn(async (_request: unknown, callback?: (snapshot: unknown) => void) => { if (callback) onSnapshot.mockImplementation(callback); return { ok: true, value: { subscriptionId: 'sub-1' } } }), unsubscribe: vi.fn(async () => ({ ok: true, value: {} })) }
    window.ykc = ykc as never
    const store = createAppStore()
    await store.start()
    expect(ykc.bootstrap).toHaveBeenCalledTimes(1)
    expect(ykc.getSnapshot).toHaveBeenCalledTimes(1)
    expect(ykc.subscribe).toHaveBeenCalledWith({}, expect.any(Function))
    store.selectPile('pile-2')
    store.mergeSnapshot({ revision: 2, piles: [{ id: 'pile-2' }, { id: 'pile-3' }] })
    store.mergeSnapshot({ revision: 1, piles: [{ id: 'pile-1' }] })
    expect(store.revision).toBe(2)
    expect(store.selectedPileId).toBe('pile-2')
    onSnapshot({ revision: 3, piles: [{ id: 'pile-2' }, { id: 'pile-4' }] })
    expect(store.revision).toBe(3)
    await store.stop()
    expect(ykc.unsubscribe).toHaveBeenCalledWith({ subscriptionId: 'sub-1' })
  })

  it('exposes typed scenario and fault drawer requests with close', () => {
    const store = createDrawersStore()
    store.openScenario('pile-1')
    expect(store.current).toEqual({ kind: 'scenario', target: 'pile-1' })
    store.openFault('pile-1/gun-01')
    expect(store.current).toEqual({ kind: 'fault', target: 'pile-1/gun-01' })
    store.close()
    expect(store.current).toBeNull()
  })

  it('starts and stops the singleton app store with the application lifecycle', async () => {
    const api = { bootstrap: vi.fn(async () => ({ ok: true, value: { snapshot: { revision: 1, piles: [] } } })), getSnapshot: vi.fn(async () => ({ ok: true, value: { revision: 1, piles: [] } })), subscribe: vi.fn(async () => ({ ok: true, value: { subscriptionId: 's' } })), unsubscribe: vi.fn(async () => ({ ok: true, value: {} })) }
    window.ykc = api as never
    const { default: App } = await import('../../src/renderer/src/App.vue')
    const { mount } = await import('@vue/test-utils')
    const wrapper = mount(App)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(api.bootstrap).toHaveBeenCalled()
    wrapper.unmount()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(api.unsubscribe).toHaveBeenCalled()
  })
})
