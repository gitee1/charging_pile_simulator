import { lstat, readdir, unlink } from 'node:fs/promises'
import path from 'node:path'

import { scenarioSchema, type Scenario } from '../../core/domain/models'
import { JsonRepository } from './json-repository'

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export interface ScenarioTemplateStore {
  list(): Promise<readonly Scenario[]>
  load(id: string): Promise<Scenario | null>
  save(template: Scenario): Promise<void>
  delete(id: string): Promise<boolean>
}

export class JsonScenarioTemplateStore implements ScenarioTemplateStore {
  readonly directory: string

  constructor(dataRoot: string) {
    if (!path.isAbsolute(dataRoot)) throw new TypeError('dataRoot must be absolute')
    this.directory = path.join(dataRoot, 'scenario-templates')
  }

  async list(): Promise<readonly Scenario[]> {
    let names: string[]
    try { names = await readdir(this.directory) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const templates: Scenario[] = []
    for (const name of names.filter((candidate) => candidate.endsWith('.json')).sort()) {
      const id = name.slice(0, -5)
      if (ID.test(id)) {
        const template = await this.load(id)
        if (template) templates.push(template)
      }
    }
    return templates
  }

  async load(id: string): Promise<Scenario | null> {
    this.validateId(id)
    const value = await this.repository(id).load()
    return value ? structuredClone(value) : null
  }

  async save(template: Scenario): Promise<void> {
    const validated = scenarioSchema.parse(template)
    this.validateId(validated.id)
    await this.repository(validated.id).save(validated)
  }

  async delete(id: string): Promise<boolean> {
    this.validateId(id)
    const target = path.join(this.directory, `${id}.json`)
    try {
      const entry = await lstat(target)
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Scenario template is not a regular file')
      await unlink(target)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  private repository(id: string): JsonRepository<typeof scenarioSchema> {
    return new JsonRepository({ dataRoot: this.directory, fileName: `${id}.json`, schema: scenarioSchema })
  }
  private validateId(id: string): void {
    if (!ID.test(id)) throw new TypeError('Invalid scenario template id')
  }
}
