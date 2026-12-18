import { app, BrowserWindow, dialog, session, ipcMain } from 'electron'
import { join } from 'node:path'
import { createAppService } from './services/app-service'
import { ExportService } from './persistence/export-service'
import { SessionLog } from './persistence/session-log'
import { ToolSettingsRepository } from './persistence/tool-settings-repository'
import { registerIpcHandlers } from './ipc/register-handlers'
import { WINDOW_OPTIONS, configureWindowSecurity } from './window-options'
import { DesktopRuntimeComposition } from './services/desktop-runtime-composition'
import { DesktopStartupCanceledError, startDesktop, stopDesktop } from './desktop-startup'

let mainWindow: BrowserWindow | undefined
let disposeHandlers: (() => void) | undefined
let appService: Awaited<ReturnType<typeof createAppService>> | undefined
let runtimeComposition: DesktopRuntimeComposition | undefined
let startupController: AbortController | undefined
let startupFlight: Promise<void> | undefined
let quitFlight: Promise<void> | undefined
let allowQuit = false

async function createWindow(signal?: AbortSignal): Promise<void> {
  const dataRoot = join(app.getPath('userData'), 'data')
  const holder: { service?: Awaited<ReturnType<typeof createAppService>> } = {}
  const started = await startDesktop({
    signal,
    openSessionLog: async () => {
      const settings = await new ToolSettingsRepository({ dataRoot }).get()
      return SessionLog.open({ dataRoot, retentionDays: settings.retentionDays })
    },
    createComposition: (sessionLog) => new DesktopRuntimeComposition({ dataRoot, sessionLog, publish: (snapshot) => holder.service?.publishSnapshot(snapshot) }),
    createService: async (sessionLog, composition) => createAppService({
      dataRoot,
      sessionLog,
      snapshotSource: () => composition.snapshot(),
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
      const window = new BrowserWindow({ ...WINDOW_OPTIONS, webPreferences: { ...WINDOW_OPTIONS.webPreferences, preload } })
      if (process.platform !== 'darwin') window.on('close', requestQuit)
      return window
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

void app.whenReady().then(() => {
  startupController = new AbortController()
  startupFlight = createWindow(startupController.signal)
  return startupFlight
}).catch((error) => {
  if (!(error instanceof DesktopStartupCanceledError)) console.error('Failed to start desktop service', error)
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', requestQuit)

function requestQuit(event: Electron.Event): void {
  if (allowQuit) return
  event.preventDefault()
  quitFlight ??= Promise.resolve().then(confirmAndQuit)
    .catch((error) => console.error('Failed to quit desktop service', error))
    .finally(() => { quitFlight = undefined })
}

async function confirmAndQuit(): Promise<void> {
  const chargingCount = runtimeComposition?.countChargingDevices() ?? 0
  if (chargingCount > 0) {
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      title: '退出软件',
      message: `有 ${chargingCount} 台设备正在充电`,
      detail: '退出会中断正在进行的模拟充电。汽车桩下次启动并登录平台后，将补传断电账单。',
      buttons: ['继续运行', '退出软件'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options)
    if (result.response !== 1) return
  }

  const dispose = disposeHandlers
  disposeHandlers = undefined
  const window = mainWindow
  mainWindow = undefined
  const composition = runtimeComposition
  const service = appService
  runtimeComposition = undefined
  appService = undefined
  await stopDesktop({
    cancelStartup: () => startupController?.abort(new DesktopStartupCanceledError()),
    startupFlight,
    dispose,
    window,
    composition,
    service,
    quit: () => { allowQuit = true; app.quit() },
  })
}

export { createWindow }
