import { describe, expect, it, vi } from 'vitest'
import { fetchLatestRelease, getReleaseUrl, isNewerVersion } from '../../../src/main/updates/github-release'

const setup = 'charging-pile-simulator-v1.10.0-windows-x64-setup.exe'
const asset = (name: string, state = 'uploaded') => ({ name, state })
const release = (props = {}) => ({ tag_name: 'v1.10.0', draft: false, prerelease: false, assets: [asset(setup), asset('latest.yml')], ...props })

const target = 'windows-x64-setup' as const

describe('GitHub Releases for desktop updates', () => {
  it('compares numeric versions and accepts the historical two-part release tag', () => {
    expect(isNewerVersion('1.10.0', '1.9.2')).toBe(true)
    expect(isNewerVersion('1.0', '1.0.0')).toBe(false)
    expect(isNewerVersion('1.0.1', '1.1.0')).toBe(false)
    expect(() => isNewerVersion('2.0.0-beta.1', '1.1.0')).toThrow('check-failed')
  })

  it('uses the fixed GitHub API and only sends a token for an authenticated request', async () => {
    const fetch = vi.fn(async () => Response.json(release()))
    const url = 'https://api.github.com/repos/gitee1/charging_pile_simulator/releases/latest'
    await expect(fetchLatestRelease({ target, fetch })).resolves.toEqual({ tag: 'v1.10.0', version: '1.10.0', hasPackage: true, hasInstallerMetadata: true })
    expect(fetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ redirect: 'error', credentials: 'omit', headers: expect.not.objectContaining({ Authorization: expect.anything() }) }))
    await fetchLatestRelease({ target, fetch, token: 'test-token' })
    expect(fetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-token' }) }))
  })

  it('does not use draft, prerelease, or unuploaded assets and matches the requested architecture', async () => {
    await expect(fetchLatestRelease({ target, fetch: async () => Response.json(release({ draft: true })) })).resolves.toBeNull()
    await expect(fetchLatestRelease({ target, fetch: async () => Response.json(release({ prerelease: true })) })).resolves.toBeNull()
    const fetch = async () => Response.json(release({ assets: [asset(setup, 'new'), asset('charging-pile-simulator-v1.10.0-macos-arm64.dmg')] }))
    await expect(fetchLatestRelease({ target, fetch })).resolves.toMatchObject({ hasPackage: false, hasInstallerMetadata: false })
    await expect(fetchLatestRelease({ target: 'macos-arm64', fetch })).resolves.toMatchObject({ hasPackage: true, hasInstallerMetadata: false })
    await expect(fetchLatestRelease({ target: 'macos-x64', fetch })).resolves.toMatchObject({ hasPackage: false })
  })

  it.each([[404, 'release-unavailable'], [401, 'access-denied'], [429, 'access-denied'], [502, 'check-failed']])('reports HTTP %s without exposing transport details', async (status, problem) => {
    await expect(fetchLatestRelease({ target, fetch: async () => new Response('sensitive response', { status }) })).rejects.toThrow(problem)
  })

  it('only constructs links to the configured repository', () => {
    const url = 'https://github.com/gitee1/charging_pile_simulator/releases'
    expect(getReleaseUrl('v1.10.0')).toBe(`${url}/tag/v1.10.0`)
    expect(getReleaseUrl('v1.0')).toBe(`${url}/tag/v1.0`)
    expect(getReleaseUrl('v1.0.0\n')).toBe(url)
    expect(getReleaseUrl('https://example.org/installer.exe')).toBe(url)
  })
})
