import type { BrowserWindow, IpcMain } from 'electron'
import { UPDATE_CHANNELS } from '../../shared/desktop-update'
import type { DesktopUpdateService } from './desktop-update-service'

export function registerUpdateHandlers(ipc: IpcMain, window: BrowserWindow, updates: DesktopUpdateService): () => void {
  const handlers = {
    [UPDATE_CHANNELS.getState]: () => updates.getState(),
    [UPDATE_CHANNELS.check]: () => updates.check(),
    [UPDATE_CHANNELS.download]: () => updates.download(),
    [UPDATE_CHANNELS.install]: () => updates.install(),
    [UPDATE_CHANNELS.openRelease]: () => updates.openRelease(),
  }
  for (const [channel, handler] of Object.entries(handlers)) {
    ipc.handle(channel, (event) => {
      if (event.sender !== window.webContents || !event.senderFrame || event.senderFrame.parent) {
        throw new Error('Invalid software update caller')
      }
      return handler()
    })
  }
  return () => { for (const channel of Object.keys(handlers)) ipc.removeHandler(channel) }
}
