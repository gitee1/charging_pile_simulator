import { contextBridge, ipcRenderer } from 'electron'
import { createPreloadApi } from './api'

contextBridge.exposeInMainWorld('ykc', createPreloadApi(ipcRenderer))
