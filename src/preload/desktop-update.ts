import type { IpcRenderer } from 'electron'
import { UPDATE_CHANNELS, type DesktopUpdateApi, type DesktopUpdateState } from '../shared/desktop-update'

export function createDesktopUpdateApi(ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>): DesktopUpdateApi {
  return {
    getState: () => ipc.invoke(UPDATE_CHANNELS.getState),
    check: () => ipc.invoke(UPDATE_CHANNELS.check),
    download: () => ipc.invoke(UPDATE_CHANNELS.download),
    install: () => ipc.invoke(UPDATE_CHANNELS.install),
    openRelease: () => ipc.invoke(UPDATE_CHANNELS.openRelease),
    onState(listener) {
      const handle = (_event: unknown, state: DesktopUpdateState) => listener(state)
      ipc.on(UPDATE_CHANNELS.changed, handle)
      return () => { ipc.removeListener(UPDATE_CHANNELS.changed, handle) }
    },
  }
}
