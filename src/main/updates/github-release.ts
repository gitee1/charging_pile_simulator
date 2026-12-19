import { z } from 'zod'
import { build } from '../../../package.json'
import type { UpdateProblem, UpdateTarget } from '../../shared/desktop-update'

const { owner, repo } = build.win.publish
export const GITHUB_UPDATE_SOURCE = { provider: 'github', owner, repo } as const
const repository = `${GITHUB_UPDATE_SOURCE.owner}/${GITHUB_UPDATE_SOURCE.repo}`
const releasesUrl = `https://github.com/${repository}/releases`
const latestApi = `https://api.github.com/repos/${repository}/releases/latest`
const stableVersion = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:\.(0|[1-9]\d{0,8}))?$/
const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.object({ name: z.string(), state: z.string() })),
})

export interface GitHubRelease {
  tag: string
  version: string
  hasPackage: boolean
  hasInstallerMetadata: boolean
}

export class GitHubReleaseError extends Error {
  constructor(readonly problem: UpdateProblem) { super(problem) }
}

export function isNewerVersion(latest: string, current: string): boolean {
  const left = parseVersion(latest)
  const right = parseVersion(current)
  if (!left || !right) throw new GitHubReleaseError('check-failed')
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return left[index] > right[index]
  }
  return false
}

function parseVersion(value: string): [number, number, number] | undefined {
  const match = stableVersion.exec(value)
  if (match && match[0] === value) return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
}

export function getReleaseUrl(tag?: string): string {
  return tag?.startsWith('v') && parseVersion(tag.slice(1)) ? `${releasesUrl}/tag/${tag}` : releasesUrl
}

export async function fetchLatestRelease(options: {
  target: Exclude<UpdateTarget, 'disabled'>
  token?: string
  fetch: (url: string, options: RequestInit) => Promise<Response>
}): Promise<GitHubRelease | null> {
  const response = await options.fetch(latestApi, {
    signal: AbortSignal.timeout(12_000),
    redirect: 'error',
    credentials: 'omit',
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
  })
  if (response.status === 404) throw new GitHubReleaseError('release-unavailable')
  if ([401, 403, 429].includes(response.status)) throw new GitHubReleaseError('access-denied')
  if (!response.ok) throw new GitHubReleaseError('check-failed')

  const release = releaseSchema.parse(await response.json())
  if (release.draft || release.prerelease) return null
  const parts = release.tag_name.startsWith('v') && parseVersion(release.tag_name.slice(1))
  if (!parts) throw new GitHubReleaseError('check-failed')
  const assets = new Set(release.assets.filter((asset) => asset.state === 'uploaded').map((asset) => asset.name))
  const extension = options.target.startsWith('windows') ? 'exe' : 'dmg'
  return {
    tag: release.tag_name,
    version: parts.join('.'),
    hasPackage: assets.has(`charging-pile-simulator-${release.tag_name}-${options.target}.${extension}`),
    hasInstallerMetadata: assets.has('latest.yml'),
  }
}
