import { describe, expect, it, vi } from 'vitest'
import { DesktopUpdateService, getUpdateTarget, type UpdateInstaller } from '../../../src/main/updates/desktop-update-service'
import type { DesktopUpdateState, UpdateTarget } from '../../../src/shared/desktop-update'

const published = { tag: 'v1.2.0', version: '1.2.0', hasPackage: true, hasInstallerMetadata: true }

function fixture(target: UpdateTarget = 'windows-x64-setup') {
  const installer = { download: vi.fn<UpdateInstaller['download']>(async () => {}), install: vi.fn<UpdateInstaller['install']>(async () => {}) }
  const onChange = vi.fn<(state: DesktopUpdateState) => void>()
  const openExternal = vi.fn(async () => {})
  const latestRelease = vi.fn(async () => published)
  const updates = new DesktopUpdateService({
    version: '1.1.0', target, latestRelease, openExternal, onChange,
    installer: target === 'windows-x64-setup' ? installer : undefined,
  })
  return { updates, latestRelease, installer, openExternal, onChange }
}

describe('desktop update service', () => {
  it('disables development builds and distinguishes installed and portable Windows', async () => {
    expect(getUpdateTarget({ isPackaged: false, platform: 'win32', arch: 'x64', isPortable: false })).toBe('disabled')
    expect(getUpdateTarget({ isPackaged: true, platform: 'win32', arch: 'x64', isPortable: true })).toBe('windows-x64-portable')
    expect(getUpdateTarget({ isPackaged: true, platform: 'darwin', arch: 'arm64', isPortable: false })).toBe('macos-arm64')
    const { updates, latestRelease } = fixture('disabled')
    await updates.check()
    expect(updates.getState().status).toBe('disabled')
    expect(latestRelease).not.toHaveBeenCalled()
  })

  it('deduplicates checks and does not downgrade to an older release', async () => {
    const { updates, latestRelease, installer } = fixture()
    latestRelease.mockResolvedValue({ ...published, version: '1.0.1' })
    await Promise.all([updates.check(), updates.check()])
    expect(updates.getState().status).toBe('current')
    expect(latestRelease).toHaveBeenCalledTimes(1)
    await updates.download()
    await updates.install()
    expect(installer.download).not.toHaveBeenCalled()
    expect(installer.install).not.toHaveBeenCalled()
  })

  it('downloads with numbered progress but requires a separate install action', async () => {
    const { updates, installer, onChange, latestRelease } = fixture()
    installer.download.mockImplementation(async (_version, progress) => { progress(28.7); progress(28.8); progress(Number.NaN); progress(110) })
    await updates.check()
    expect(updates.getState()).toMatchObject({ status: 'available', release: { canDownload: true } })
    await Promise.all([updates.download(), updates.download()])
    expect(installer.download).toHaveBeenCalledExactlyOnceWith('1.2.0', expect.any(Function))
    expect(onChange.mock.calls.map(([state]) => [state.revision, state.status, 'percent' in state ? state.percent : null])).toEqual([
      [1, 'checking', null], [2, 'available', null], [3, 'downloading', null], [4, 'downloading', 29], [5, 'downloading', 100], [6, 'ready', null],
    ])
    await updates.check()
    expect(latestRelease).toHaveBeenCalledTimes(1)
    expect(installer.install).not.toHaveBeenCalled()
    await Promise.all([updates.install(), updates.install()])
    expect(installer.install).toHaveBeenCalledTimes(1)
    expect(updates.getState().status).toBe('ready') // The native quit confirmation was canceled.
  })

  it.each(['windows-x64-setup', 'windows-x64-portable', 'macos-x64'] as const)('falls back to the release page for %s without installer metadata', async (target) => {
    const { updates, openExternal, installer, latestRelease } = fixture(target)
    latestRelease.mockResolvedValue({ ...published, hasInstallerMetadata: target !== 'windows-x64-setup' })
    await updates.check()
    expect(updates.getState()).toMatchObject({ status: 'available', release: { canDownload: false } })
    await updates.download()
    expect(installer.download).not.toHaveBeenCalled()
    await updates.openRelease()
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/gitee1/charging_pile_simulator/releases/tag/v1.2.0')
  })

  it('keeps download failure retryable without relaying sensitive errors', async () => {
    const { updates, installer } = fixture()
    installer.download.mockRejectedValueOnce(new Error('sensitive detail'))
    await updates.check()
    await updates.download()
    expect(updates.getState()).toMatchObject({ status: 'error', problem: 'download-failed' })
    expect(JSON.stringify(updates.getState())).not.toContain('sensitive detail')
    await updates.install()
    expect(installer.install).not.toHaveBeenCalled()
    await updates.check()
    await updates.download()
    expect(updates.getState().status).toBe('ready')
  })
})
