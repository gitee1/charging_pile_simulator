import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { updater, create } = vi.hoisted(() => ({
  updater: { instance: undefined as unknown as EventEmitter & {
    checkForUpdates: ReturnType<typeof vi.fn>
    downloadUpdate: ReturnType<typeof vi.fn>
    install: ReturnType<typeof vi.fn>
  } & Record<string, unknown> },
  create: vi.fn(),
}))
vi.mock('electron-updater', async () => {
  const { EventEmitter } = await import('node:events')
  return { NsisUpdater: class extends EventEmitter {
    checkForUpdates = vi.fn()
    downloadUpdate = vi.fn()
    install = vi.fn(() => true)
    constructor(options: unknown) { super(); create(options); updater.instance = this as unknown as typeof updater.instance }
  } }
})

import { createNsisInstaller } from '../../../src/main/updates/nsis-installer'

const version = '1.2.0'
const url = `charging-pile-simulator-v${version}-windows-x64-setup.exe`
const sha512 = Buffer.alloc(64, 0x53).toString('base64')
const metadata = (file = { url, sha512 }) => ({ isUpdateAvailable: true, updateInfo: { version, files: [file] } })

beforeEach(() => { create.mockClear() })

describe('NSIS GitHub installer', () => {
  it('uses the provided token, a full verified download and explicit install only', async () => {
    const quitToInstall = vi.fn(async (start: () => boolean) => { expect(start()).toBe(true) })
    const installer = createNsisInstaller({ token: 'test-token', quitToInstall })
    const provider = updater.instance
    expect(create).toHaveBeenCalledWith({ provider: 'github', owner: 'gitee1', repo: 'charging_pile_simulator', token: 'test-token' })
    expect(provider).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false, allowDowngrade: false, allowPrerelease: false, disableDifferentialDownload: true, disableWebInstaller: true, logger: null })
    provider.checkForUpdates.mockResolvedValue(metadata())
    provider.downloadUpdate.mockImplementation(async () => { provider.emit('download-progress', { percent: 51.3 }) })
    const progress = vi.fn()
    await installer.download(version, progress)
    expect(progress).toHaveBeenCalledExactlyOnceWith(51.3)
    expect(provider.listenerCount('download-progress')).toBe(0)
    expect(quitToInstall).not.toHaveBeenCalled()
    await installer.install()
    expect(quitToInstall).toHaveBeenCalledTimes(1)
    expect(provider.install).toHaveBeenCalledExactlyOnceWith(false, true)
  })

  it.each([metadata({ url: 'portable.exe', sha512 }), metadata({ url, sha512: 'invalid' }), { ...metadata(), isUpdateAvailable: false }, { ...metadata(), updateInfo: { version: '1.3.0', files: [{ url, sha512 }] } }])('does not download a package that does not match the selected stable release', async (result) => {
    const installer = createNsisInstaller({ quitToInstall: vi.fn() })
    updater.instance.checkForUpdates.mockResolvedValue(result)
    await expect(installer.download(version, vi.fn())).rejects.toThrow('metadata does not match')
    expect(updater.instance.downloadUpdate).not.toHaveBeenCalled()
  })
})
