import type { DesktopUpdateState, UpdateDetails, UpdateTarget } from '../../shared/desktop-update'
import { getReleaseUrl, GitHubReleaseError, isNewerVersion, type GitHubRelease } from './github-release'

export interface UpdateInstaller {
  download(version: string, onProgress: (percent: number) => void): Promise<void>
  install(): Promise<void>
}

export function getUpdateTarget(options: {
  isPackaged: boolean; platform: string; arch: string; isPortable: boolean
}): UpdateTarget {
  if (options.isPackaged) {
    if (options.platform === 'win32' && options.arch === 'x64') return options.isPortable ? 'windows-x64-portable' : 'windows-x64-setup'
    if (options.platform === 'darwin' && (options.arch === 'x64' || options.arch === 'arm64')) return `macos-${options.arch}`
  }
  return 'disabled'
}

interface DesktopUpdateOptions {
  version: string
  target: UpdateTarget
  latestRelease: () => Promise<GitHubRelease | null>
  installer?: UpdateInstaller
  openExternal: (url: string) => Promise<void>
  onChange: (state: DesktopUpdateState) => void
}

export class DesktopUpdateService {
  private details: UpdateDetails
  private revision = 0

  constructor(private readonly options: DesktopUpdateOptions) {
    this.details = { status: options.target === 'disabled' ? 'disabled' : 'idle' }
  }

  getState(): DesktopUpdateState {
    return { ...this.details, currentVersion: this.options.version, target: this.options.target, revision: this.revision }
  }

  async check(): Promise<void> {
    if (['disabled', 'checking', 'downloading', 'ready', 'installing'].includes(this.details.status)) return
    this.change({ status: 'checking' })
    try {
      const release = await this.options.latestRelease()
      if (!release || !isNewerVersion(release.version, this.options.version)) {
        this.change({ status: 'current' })
        return
      }
      const { tag, version, hasPackage, hasInstallerMetadata } = release
      this.change({ status: 'available', release: {
        tag, version, hasPackage,
        canDownload: Boolean(this.options.installer && hasPackage && hasInstallerMetadata),
      } })
    } catch (error) {
      this.change({ status: 'error', problem: error instanceof GitHubReleaseError ? error.problem : 'check-failed' })
    }
  }

  async download(): Promise<void> {
    const installer = this.options.installer
    if (!installer || this.details.status !== 'available' || !this.details.release.canDownload) return
    const { release } = this.details
    this.change({ status: 'downloading', release, percent: null })
    try {
      await installer.download(release.version, (value) => {
        if (this.details.status !== 'downloading' || !Number.isFinite(value)) return
        const percent = Math.max(0, Math.min(100, Math.round(value)))
        if (this.details.percent !== percent) this.change({ status: 'downloading', release, percent })
      })
      this.change({ status: 'ready', release })
    } catch {
      this.change({ status: 'error', problem: 'download-failed', release })
    }
  }

  async install(): Promise<void> {
    const installer = this.options.installer
    if (!installer || this.details.status !== 'ready') return
    const { release } = this.details
    this.change({ status: 'installing', release })
    try {
      await installer.install()
      // On cancellation the user can continue with the already downloaded update.
      this.change({ status: 'ready', release })
    } catch {
      this.change({ status: 'error', problem: 'install-failed', release })
    }
  }

  openRelease(): Promise<void> {
    return this.options.openExternal(getReleaseUrl('release' in this.details ? this.details.release?.tag : undefined))
  }

  private change(details: UpdateDetails): void {
    this.details = details
    this.revision++
    this.options.onChange(this.getState())
  }
}
