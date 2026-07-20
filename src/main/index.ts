import { app, BrowserWindow, dialog, session, ipcMain } from 'electron'
import { join } from 'node:path'
import { createAppService } from './services/app-service'
import { ExportService } from './persistence/export-service'
import { registerIpcHandlers } from './ipc/register-handlers'
import { WINDOW_OPTIONS, configureWindowSecurity } from './window-options'
import { DesktopRuntimeComposition } from './services/desktop-runtime-composition'

let mainWindow: BrowserWindow | undefined
let disposeHandlers: (() => void) | undefined
let appService: Awaited<ReturnType<typeof createAppService>> | undefined
let runtimeComposition: DesktopRuntimeComposition | undefined
let quitting = false

async function createWindow(): Promise<void> {
  const dataRoot = join(app.getPath('userData'), 'data')
  const composition = new DesktopRuntimeComposition({ dataRoot, publish: (snapshot) => appService?.publishSnapshot(snapshot) })
  const service = await createAppService({
    dataRoot,
    runtimeCommandService: composition.commandService,
    operationPorts: composition.operationPorts,
    approvedFilePort: {
      requestContent: async () => {
        const result = await dialog.showOpenDialog({ properties: ['openFile'] })
        if (result.canceled || !result.filePaths[0]) return null
        const { readFile } = await import('node:fs/promises')
        return { content: await readFile(result.filePaths[0], 'utf8') }
      },
      requestDestination: async ({ format }) => {
        const result = await dialog.showSaveDialog({ defaultPath: `ykc-configuration.${format}` })
        if (result.canceled || !result.filePath) return null
        const { writeFile } = await import('node:fs/promises')
        return { write: async (content: string) => writeFile(result.filePath, content, 'utf8') }
      },
    },
    exportServiceFactory: (sessionLog) => new ExportService(sessionLog),
    exportDestinationPort: {
      requestDestination: async (kind) => {
        const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], title: `选择 ${kind} 导出目录` })
        if (result.canceled || !result.filePaths[0]) return null
        return { destination: result.filePaths[0] }
      },
    },
  })
  runtimeComposition = composition
  appService = service
  service.publishSnapshot(await composition.snapshot())
  const preload = join(__dirname, '../preload/index.js')
  mainWindow = new BrowserWindow({ ...WINDOW_OPTIONS, webPreferences: { ...WINDOW_OPTIONS.webPreferences, preload } })
  configureWindowSecurity(mainWindow.webContents, session.defaultSession)
  disposeHandlers = registerIpcHandlers(ipcMain, service)
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  if (process.env.ELECTRON_RENDERER_URL) await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else await mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  mainWindow.on('closed', () => { mainWindow = undefined })
}

void app.whenReady().then(createWindow)
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  const dispose = disposeHandlers
  disposeHandlers = undefined
  dispose?.()
  const services = [runtimeComposition?.close(), appService?.close()].filter((flight): flight is Promise<void> => Boolean(flight))
  void Promise.allSettled(services).then((results) => {
    for (const result of results) if (result.status === 'rejected') console.error('Failed to close desktop service during shutdown', result.reason)
    runtimeComposition = undefined; appService = undefined; app.quit()
  })
})

export { createWindow }
