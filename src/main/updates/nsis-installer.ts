import { NsisUpdater } from 'electron-updater'
import { GITHUB_UPDATE_SOURCE } from './github-release'
import type { UpdateInstaller } from './desktop-update-service'

export function createNsisInstaller(options: {
  token?: string
  quitToInstall: (launchInstaller: () => boolean) => Promise<void>
}): UpdateInstaller {
  const updater = new NsisUpdater({ ...GITHUB_UPDATE_SOURCE, ...(options.token ? { token: options.token } : {}) })
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.allowPrerelease = false
  updater.allowDowngrade = false
  updater.disableDifferentialDownload = true
  updater.disableWebInstaller = true
  // Do not log HTTP errors that may contain credentials or bearer download URLs.
  updater.logger = null
  updater.on('error', () => { /* The check/download promises report failures to the caller. */ })

  return {
    async download(version, onProgress) {
      // Use a full, SHA-512 verified installer. If the release changed since the
      // user saw it, require a new check instead of quietly downloading it.
      const result = await updater.checkForUpdates()
      const expectedFile = `charging-pile-simulator-v${version}-windows-x64-setup.exe`
      const files = result?.updateInfo.files
      if (!result?.isUpdateAvailable || result.updateInfo.version !== version ||
          files?.length !== 1 || files[0].url !== expectedFile || !/^[A-Za-z0-9+/]{86}==$/.test(files[0].sha512)) {
        throw new Error('The GitHub update metadata does not match the selected installer')
      }
      const progress = ({ percent }: { percent: number }) => onProgress(percent)
      updater.on('download-progress', progress)
      try { await updater.downloadUpdate() } finally { updater.removeListener('download-progress', progress) }
    },
    install: () => options.quitToInstall(() => updater.install(false, true)),
  }
}
