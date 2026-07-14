import { afterEach, describe, expect, it } from 'vitest'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const sourceVerifier = fileURLToPath(
  new URL('../../scripts/verify-protocol-reference.mjs', import.meta.url),
)
const sourceReference = fileURLToPath(
  new URL('../../docs/reference/ykc-platform-protocol-v1.6.pdf', import.meta.url),
)
const temporaryRepositories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map((repository) =>
      rm(repository, { recursive: true, force: true }),
    ),
  )
})

async function createFakeRepository(): Promise<{ referencePath: string; verifierPath: string }> {
  const repository = await mkdtemp(join(tmpdir(), 'ykc-protocol-verifier-'))
  const verifierPath = join(repository, 'scripts', 'verify-protocol-reference.mjs')
  const referencePath = join(repository, 'docs', 'reference', 'ykc-platform-protocol-v1.6.pdf')

  temporaryRepositories.push(repository)
  await mkdir(dirname(verifierPath), { recursive: true })
  await copyFile(sourceVerifier, verifierPath)

  return { referencePath, verifierPath }
}

function runVerifier(verifierPath: string) {
  return spawnSync(process.execPath, [verifierPath], { encoding: 'utf8' })
}

describe('protocol reference verifier', () => {
  it('accepts the unchanged protocol reference', async () => {
    const { referencePath, verifierPath } = await createFakeRepository()
    await mkdir(dirname(referencePath), { recursive: true })
    await copyFile(sourceReference, referencePath)

    const result = runVerifier(verifierPath)

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Protocol reference verified:')
    expect(result.stderr).toBe('')
  })

  it('reports a missing protocol reference', async () => {
    const { verifierPath } = await createFakeRepository()

    const result = runVerifier(verifierPath)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Protocol reference is missing:')
  })

  it('rejects a protocol reference with a different hash', async () => {
    const { referencePath, verifierPath } = await createFakeRepository()
    await mkdir(dirname(referencePath), { recursive: true })
    await writeFile(referencePath, 'not the approved protocol reference')

    const result = runVerifier(verifierPath)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Protocol reference hash mismatch')
    expect(result.stderr).toContain('Expected: 3D9BF99D')
    expect(result.stderr).toContain('Actual:')
  })
})
