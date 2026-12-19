import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMain } from 'electron'
import { createDesktopUpdateApi } from '../../../src/preload/desktop-update'
import { UPDATE_CHANNELS } from '../../../src/shared/desktop-update'
import { registerUpdateHandlers } from '../../../src/main/updates/register-update-handlers'
import type { DesktopUpdateService } from '../../../src/main/updates/desktop-update-service'

describe('update IPC', () => {
  it('only accepts top-level calls from the application window and removes all handlers on dispose', () => {
    const send = {}
    const window = { webContents: send } as BrowserWindow
    const ipc = { handle: vi.fn(), removeHandler: vi.fn() }
    const openRelease = vi.fn()
    const dispose = registerUpdateHandlers(ipc as unknown as IpcMain, window, { openRelease } as unknown as DesktopUpdateService)
    const listener = ipc.handle.mock.calls.find(([channel]) => channel === UPDATE_CHANNELS.openRelease)?.[1]
    expect(() => listener({ sender: {}, senderFrame: { parent: null } })).toThrow('Invalid software update caller')
    expect(() => listener({ sender: send, senderFrame: null })).toThrow('Invalid software update caller')
    expect(() => listener({ sender: send, senderFrame: { parent: {} } })).toThrow('Invalid software update caller')
    expect(openRelease).not.toHaveBeenCalled()
    listener({ sender: send, senderFrame: { parent: null } }, 'https://arbitrary.example')
    expect(openRelease).toHaveBeenCalledExactlyOnceWith()
    dispose()
    expect(ipc.removeHandler.mock.calls).toEqual(ipc.handle.mock.calls.map(([channel]) => [channel]))
  })

  it('preload exposes fixed actions and forwards update data without exposing the event object', async () => {
    const ipc = { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
    const api = createDesktopUpdateApi(ipc)
    await api.install()
    expect(ipc.invoke).toHaveBeenCalledExactlyOnceWith(UPDATE_CHANNELS.install)
    const listener = vi.fn()
    const unsubscribe = api.onState(listener)
    const [channel, forward] = ipc.on.mock.calls[0]
    const state = { currentVersion: '1.1.0', status: 'current', revision: 2, target: 'windows-x64-setup' }
    expect(channel).toBe(UPDATE_CHANNELS.changed)
    forward({ sender: 'not exposed' }, state)
    expect(listener).toHaveBeenCalledExactlyOnceWith(state)
    unsubscribe()
    expect(ipc.removeListener).toHaveBeenCalledExactlyOnceWith(channel, forward)
  })
})
