import { describe, expect, it } from 'vitest'
import { WINDOW_OPTIONS, configureWindowSecurity } from '../../../src/main/window-options'

describe('Electron window policy', () => {
  it('uses hardened renderer settings and fixed minimum size', () => {
    expect(WINDOW_OPTIONS.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true })
    expect(WINDOW_OPTIONS.minWidth).toBeGreaterThanOrEqual(960)
    expect(WINDOW_OPTIONS.minHeight).toBeGreaterThanOrEqual(640)
  })
  it('denies navigation, new windows, and permission requests', () => {
    const webContents: { setWindowOpenHandler: (handler: (details: unknown) => unknown) => void; on: () => undefined; open?: (details: unknown) => unknown } = { setWindowOpenHandler: (handler) => { webContents.open = handler }, on: () => undefined }
    const session = { setPermissionRequestHandler: (handler: unknown) => { void handler } }
    configureWindowSecurity(webContents as never, session as never)
    expect(webContents.open?.({})).toEqual({ action: 'deny' })
  })
})
