import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { scenarioSchema } from '../../../src/core/domain/models'
import { DefaultScenarioSeeder, loadBundledDefaultScenarios } from '../../../src/main/persistence/default-scenarios'

const temporaryRoot = () => mkdtemp(path.join(tmpdir(), 'ykc-defaults-'))

describe('default scenarios', () => {
  it('ships valid AC and DC defaults with distinct types', async () => {
    const defaults = await loadBundledDefaultScenarios()
    expect(defaults.map((value) => scenarioSchema.parse(value).pileType)).toEqual(['AC', 'DC'])
  })

  it('seeds exactly once and never overwrites user edits or recreates a deleted template', async () => {
    const root = await temporaryRoot()
    const seeder = new DefaultScenarioSeeder(root)
    expect(await seeder.seed()).toEqual({ seeded: 2 })
    const acPath = path.join(root, 'scenario-templates', 'ac-normal.json')
    const edited = { ...JSON.parse(await readFile(acPath, 'utf8')), name: '用户编辑' }
    await writeFile(acPath, JSON.stringify(edited))
    expect(await seeder.seed()).toEqual({ seeded: 0 })
    expect(JSON.parse(await readFile(acPath, 'utf8')).name).toBe('用户编辑')
    await rm(acPath)
    expect(await new DefaultScenarioSeeder(root).seed()).toEqual({ seeded: 0 })
    await expect(readFile(acPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
