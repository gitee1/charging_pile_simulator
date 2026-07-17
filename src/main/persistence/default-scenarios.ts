import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { scenarioSchema, type Scenario } from '../../core/domain/models'

const DEFAULT_FILES = ['ac-normal.json', 'dc-normal.json'] as const

export async function loadBundledDefaultScenarios(): Promise<[Scenario, Scenario]> {
  const parsed = await Promise.all(DEFAULT_FILES.map(async (name) => {
    const filePath = fileURLToPath(new URL(`../defaults/${name}`, import.meta.url))
    return scenarioSchema.parse(JSON.parse(await readFile(filePath, 'utf8')))
  }))
  return parsed as [Scenario, Scenario]
}

export class DefaultScenarioSeeder {
  private readonly directory: string
  private readonly marker: string
  constructor(dataRoot: string) {
    this.directory = path.join(dataRoot, 'scenario-templates')
    this.marker = path.join(this.directory, '.defaults-seeded-v1')
  }

  async seed(): Promise<{ seeded: number }> {
    await mkdir(this.directory, { recursive: true })
    try {
      await readFile(this.marker)
      return { seeded: 0 }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const defaults = await loadBundledDefaultScenarios()
    let seeded = 0
    for (let index = 0; index < DEFAULT_FILES.length; index += 1) {
      const destination = path.join(this.directory, DEFAULT_FILES[index])
      try {
        await writeFile(destination, `${JSON.stringify(defaults[index], null, 2)}\n`, { flag: 'wx' })
        seeded += 1
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    await writeFile(this.marker, '1\n', { flag: 'wx' }).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    return { seeded }
  }
}
