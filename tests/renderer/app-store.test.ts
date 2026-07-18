import { describe, expect, it, vi } from 'vitest'

import { createAppStore } from '../../src/renderer/src/stores/app'
import { createDrawersStore } from '../../src/renderer/src/stores/drawers'

describe('renderer app store', () => {
  it('subscribes once, unsubscribes, drops stale revisions, and preserves selected pile', async () => {
    const subscribe = vi.fn(async () => ({ subscriptionId: 'sub-1' }))
    const unsubscribe = vi.fn(async () => undefined)
    const store = createAppStore({ subscribe, unsubscribe })
    await store.start()
    expect(subscribe).toHaveBeenCalledTimes(1)
    store.selectPile('pile-2')
    store.mergeSnapshot({ revision: 2, piles: [{ id: 'pile-2' }, { id: 'pile-3' }] })
    store.mergeSnapshot({ revision: 1, piles: [{ id: 'pile-1' }] })
    expect(store.revision).toBe(2)
    expect(store.selectedPileId).toBe('pile-2')
    await store.stop()
    expect(unsubscribe).toHaveBeenCalledWith('sub-1')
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
})
