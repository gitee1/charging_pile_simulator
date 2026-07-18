import type { BrowserWindowConstructorOptions, Session, WebContents } from 'electron'

export const WINDOW_OPTIONS: BrowserWindowConstructorOptions = {
  width: 1440,
  height: 900,
  minWidth: 960,
  minHeight: 640,
  show: false,
  webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: undefined },
}

export function configureWindowSecurity(webContents: Pick<WebContents, 'setWindowOpenHandler' | 'on'>, session: Pick<Session, 'setPermissionRequestHandler'>): void {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  webContents.on('will-navigate', (event) => { event.preventDefault() })
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
}
