import { describe, expect, it, vi } from 'vitest'
import { IPC_OPERATION_CHANNELS } from '../../../src/main/ipc/channels'
import { createPreloadApi } from '../../../src/preload/api'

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
})
