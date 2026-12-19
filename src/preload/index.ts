import { contextBridge, ipcRenderer } from 'electron'
import { createPreloadApi } from './api'
import { createDesktopUpdateApi } from './desktop-update'

contextBridge.exposeInMainWorld('ykc', createPreloadApi(ipcRenderer))
contextBridge.exposeInMainWorld('desktopUpdates', createDesktopUpdateApi(ipcRenderer))
