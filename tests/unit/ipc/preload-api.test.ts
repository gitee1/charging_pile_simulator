import { describe, expect, it, vi } from 'vitest'
import { IPC_OPERATION_CHANNELS } from '../../../src/main/ipc/channels'
import { createPreloadApi } from '../../../src/preload/api'
import { SNAPSHOT_EVENTS_CHANNEL } from '../../../src/main/ipc/channels'

describe('preload API', () => {
  it('exposes an explicit method for every operation on its fixed channel', async () => {
    const invoke = vi.fn(async (channel: string, request: unknown) => ({ channel, request }))
    const api = createPreloadApi({ invoke } as never)
    for (const [operation, channel] of Object.entries(IPC_OPERATION_CHANNELS)) {
      const method = operation as keyof typeof api
      expect(typeof api[method]).toBe('function')
      await (api[method] as (request?: unknown) => unknown)({})
      expect(invoke).toHaveBeenLastCalledWith(channel, {})
    }
    expect('runAction' in api).toBe(false)
  })

  it('relays subscribe events and removes the listener on unsubscribe', async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>()
    const ipc = { invoke: vi.fn(async (channel: string) => channel.includes('subscribe') && !channel.includes('unsubscribe') ? { ok: true, value: { subscriptionId: 'sub-1' } } : { ok: true, value: {} }), on: vi.fn((channel, listener) => listeners.set(channel, listener)), removeListener: vi.fn((channel) => listeners.delete(channel)) }
    const api = createPreloadApi(ipc as never); const callback = vi.fn()
    await api.subscribe({}, callback)
    listeners.get(SNAPSHOT_EVENTS_CHANNEL)?.({}, { subscriptionId: 'sub-1', snapshot: { revision: 2 } })
    listeners.get(SNAPSHOT_EVENTS_CHANNEL)?.({}, { subscriptionId: 'sub-1', log: { type: 0x31 } })
    expect(callback).toHaveBeenNthCalledWith(1, { snapshot: { revision: 2 } })
    expect(callback).toHaveBeenNthCalledWith(2, { log: { type: 0x31 } })
    await api.unsubscribe({ subscriptionId: 'sub-1' })
    expect(ipc.removeListener).toHaveBeenCalledWith(SNAPSHOT_EVENTS_CHANNEL, expect.any(Function))
  })
})
