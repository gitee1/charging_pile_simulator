export type UpdateTarget = 'windows-x64-setup' | 'windows-x64-portable' | 'macos-arm64' | 'macos-x64' | 'disabled'
export type UpdateProblem = 'release-unavailable' | 'access-denied' | 'check-failed' | 'download-failed' | 'install-failed'

export interface UpdateRelease {
  tag: string
  version: string
  hasPackage: boolean
  canDownload: boolean
}

export type UpdateDetails =
  | { status: 'idle' | 'disabled' | 'checking' | 'current' }
  | { status: 'available' | 'ready' | 'installing'; release: UpdateRelease }
  | { status: 'downloading'; release: UpdateRelease; percent: number | null }
  | { status: 'error'; problem: UpdateProblem; release?: UpdateRelease }

export type DesktopUpdateState = UpdateDetails & {
  currentVersion: string
  target: UpdateTarget
  revision: number
}

export const UPDATE_CHANNELS = {
  getState: 'ykc:update:get-state',
  check: 'ykc:update:check',
  download: 'ykc:update:download',
  install: 'ykc:update:install',
  openRelease: 'ykc:update:open-release',
  changed: 'ykc:update:changed',
} as const

export interface DesktopUpdateApi {
  getState(): Promise<DesktopUpdateState>
  check(): Promise<void>
  download(): Promise<void>
  install(): Promise<void>
  openRelease(): Promise<void>
  onState(listener: (state: DesktopUpdateState) => void): () => void
}
