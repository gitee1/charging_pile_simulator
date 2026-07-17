import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { scenarioSchema, type Scenario } from '../../core/domain/models'
import { JsonScenarioTemplateStore, type ScenarioTemplateStore } from './scenario-template-store'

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
  private readonly store: ScenarioTemplateStore
  constructor(dataRoot: string, store: ScenarioTemplateStore = new JsonScenarioTemplateStore(dataRoot)) {
    this.directory = path.join(dataRoot, 'scenario-templates')
    this.marker = path.join(this.directory, '.defaults-seeded-v1')
    this.store = store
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
    for (const template of defaults) {
      if (await this.store.load(template.id)) continue
      await this.store.save(template)
      seeded += 1
    }
    await writeFile(this.marker, '1\n', { flag: 'wx' }).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    return { seeded }
  }
}
