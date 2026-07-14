import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const expectedHash = '3D9BF99DED5D38D257099CF47739F1A26314B31661270CE6A6A746A1F280C408'
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const referencePath = resolve(repositoryRoot, 'docs/reference/ykc-platform-protocol-v1.6.pdf')

let reference

try {
  reference = await readFile(referencePath)
} catch (error) {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    console.error(`Protocol reference is missing: ${referencePath}`)
    process.exitCode = 1
  } else {
    throw error
  }
}

if (reference) {
  const actualHash = createHash('sha256').update(reference).digest('hex').toUpperCase()

  if (actualHash !== expectedHash) {
    console.error(
      `Protocol reference hash mismatch for ${referencePath}\nExpected: ${expectedHash}\nActual:   ${actualHash}`,
    )
    process.exitCode = 1
  } else {
    console.log(`Protocol reference verified: ${actualHash}`)
  }
}
