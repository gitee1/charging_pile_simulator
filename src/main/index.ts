import { app, BrowserWindow, dialog, session, ipcMain } from 'electron'
import { join } from 'node:path'
import { createAppService } from './services/app-service'
import { ExportService } from './persistence/export-service'
import { SessionLog } from './persistence/session-log'
import { ToolSettingsRepository } from './persistence/tool-settings-repository'
import { registerIpcHandlers } from './ipc/register-handlers'
import { WINDOW_OPTIONS, configureWindowSecurity } from './window-options'
import { DesktopRuntimeComposition } from './services/desktop-runtime-composition'
import { startDesktop } from './desktop-startup'

let mainWindow: BrowserWindow | undefined
let disposeHandlers: (() => void) | undefined
let appService: Awaited<ReturnType<typeof createAppService>> | undefined
let runtimeComposition: DesktopRuntimeComposition | undefined
let quitting = false

async function createWindow(): Promise<void> {
  const dataRoot = join(app.getPath('userData'), 'data')
  const holder: { service?: Awaited<ReturnType<typeof createAppService>> } = {}
  const started = await startDesktop({
    openSessionLog: async () => {
      const settings = await new ToolSettingsRepository({ dataRoot }).get()
      return SessionLog.open({ dataRoot, retentionDays: settings.retentionDays })
    },
    createComposition: (sessionLog) => new DesktopRuntimeComposition({ dataRoot, sessionLog, publish: (snapshot) => holder.service?.publishSnapshot(snapshot) }),
    createService: async (sessionLog, composition) => createAppService({
      dataRoot,
      sessionLog,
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
    }),
    initializeService: async (service, composition) => {
      holder.service = service
      service.publishSnapshot(await composition.snapshot())
    },
    createWindow: () => {
      const preload = join(__dirname, '../preload/index.js')
      return new BrowserWindow({ ...WINDOW_OPTIONS, webPreferences: { ...WINDOW_OPTIONS.webPreferences, preload } })
    },
    prepareWindow: (window, service) => {
      configureWindowSecurity(window.webContents, session.defaultSession)
      return registerIpcHandlers(ipcMain, service)
    },
    initializeWindow: async (window) => {
      window.once('ready-to-show', () => window.show())
      if (process.env.ELECTRON_RENDERER_URL) await window.loadURL(process.env.ELECTRON_RENDERER_URL)
      else await window.loadFile(join(__dirname, '../renderer/index.html'))
    },
    quit: () => app.quit(),
  })
  runtimeComposition = started.composition
  appService = started.service
  mainWindow = started.window
  disposeHandlers = started.dispose
  mainWindow.on('closed', () => { mainWindow = undefined })
}

void app.whenReady().then(createWindow).catch((error) => console.error('Failed to start desktop service', error))
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  const dispose = disposeHandlers
  disposeHandlers = undefined
  dispose?.()
  void (async () => {
    const failures: unknown[] = []
    try { await runtimeComposition?.close() } catch (error) { failures.push(error) }
    try { await appService?.close() } catch (error) { failures.push(error) }
    for (const failure of failures) console.error('Failed to close desktop service during shutdown', failure)
    runtimeComposition = undefined; appService = undefined; app.quit()
  })()
})

export { createWindow }
