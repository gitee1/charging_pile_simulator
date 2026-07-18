import { z } from 'zod'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { JsonRepository } from './json-repository'

export const toolSettingsSchema = z.object({
  schemaVersion: z.literal(1),
  testClockOffsetMs: z.number().int().min(-31_536_000_000).max(31_536_000_000),
  retentionDays: z.number().int().min(1).max(365),
  snapshotRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
}).strict()
export type ToolSettings = Omit<z.output<typeof toolSettingsSchema>, 'schemaVersion' | 'snapshotRevision'>
const defaults: z.output<typeof toolSettingsSchema> = { schemaVersion: 1, testClockOffsetMs: 0, retentionDays: 30, snapshotRevision: 0 }

export class ToolSettingsRepository {
  private readonly repository: JsonRepository<typeof toolSettingsSchema>
  private readonly target: string
  private tail = Promise.resolve()
  constructor(options: { readonly dataRoot: string } | string) {
    const dataRoot = typeof options === 'string' ? options : options.dataRoot
    this.target = path.join(dataRoot, 'tool-settings.json')
    this.repository = new JsonRepository({ dataRoot, fileName: 'tool-settings.json', schema: toolSettingsSchema })
  }
  async get(): Promise<ToolSettings> { const { schemaVersion, snapshotRevision, ...settings } = await this.load(); void schemaVersion; void snapshotRevision; return settings }
  async getSnapshotRevision(): Promise<number> { return (await this.load()).snapshotRevision }
  snapshotRevisionSync(): number {
    try { return toolSettingsSchema.parse(JSON.parse(readFileSync(this.target, 'utf8'))).snapshotRevision }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
      if (error instanceof SyntaxError || error instanceof z.ZodError) throw error
      return 0
    }
  }
  updateSnapshotRevision(revision: number): Promise<number> {
    const operation = this.tail.catch(() => undefined).then(async () => {
      const next = toolSettingsSchema.parse({ ...await this.load(), snapshotRevision: revision })
      await this.repository.save(next)
      return next.snapshotRevision
    })
    this.tail = operation.then(() => undefined, () => undefined)
    return operation
  }
  update(patch: Partial<ToolSettings>): Promise<ToolSettings> {
    const operation = this.tail.catch(() => undefined).then(async () => {
      const next = toolSettingsSchema.parse({ ...await this.load(), ...patch })
      await this.repository.save(next)
      const { schemaVersion, snapshotRevision, ...settings } = next
      void schemaVersion
      void snapshotRevision
      return settings
    })
    this.tail = operation.then(() => undefined, () => undefined)
    return operation
  }
  private async load() { return await this.repository.load() ?? { ...defaults } }
}
