import path from 'node:path'

import { z } from 'zod'

import { rateSettingSchema } from '../../core/domain/models'
import { JsonRepository } from './json-repository'

export const billingPresetSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  name: z.string().trim().min(1).max(128),
  model: rateSettingSchema,
}).strict()
const documentSchema = z.object({ schemaVersion: z.literal(1), presets: z.array(billingPresetSchema).max(1000) }).strict()
export type BillingPreset = z.output<typeof billingPresetSchema>
const queues = new Map<string, Promise<unknown>>()

export class BillingModelRepository {
  private readonly repository: JsonRepository<typeof documentSchema>
  private readonly key: string
  constructor(options: { readonly dataRoot: string } | string) {
    const dataRoot = typeof options === 'string' ? options : options.dataRoot
    this.key = path.normalize(path.resolve(dataRoot, 'billing-models.json'))
    this.repository = new JsonRepository({ dataRoot, fileName: 'billing-models.json', schema: documentSchema })
  }
  async list(): Promise<readonly BillingPreset[]> { return structuredClone((await this.load()).presets) }
  async get(id: string): Promise<BillingPreset | null> { const value = (await this.load()).presets.find((preset) => preset.id === id); return value ? structuredClone(value) : null }
  create(input: unknown): Promise<BillingPreset> { return this.mutate((presets) => { const value = billingPresetSchema.parse(input); if (presets.some(({ id }) => id === value.id)) throw new Error(`Duplicate billing preset: ${value.id}`); presets.push(value); return value }) }
  update(id: string, patch: Partial<BillingPreset>): Promise<BillingPreset> { return this.mutate((presets) => { const index = presets.findIndex((preset) => preset.id === id); if (index < 0) throw new Error(`Billing preset not found: ${id}`); const value = billingPresetSchema.parse({ ...presets[index], ...patch }); if (value.id !== id && presets.some((preset, candidate) => candidate !== index && preset.id === value.id)) throw new Error(`Duplicate billing preset: ${value.id}`); presets[index] = value; return value }) }
  delete(id: string): Promise<boolean> { return this.mutate((presets) => { const index = presets.findIndex((preset) => preset.id === id); if (index < 0) return false; presets.splice(index, 1); return true }) }
  replaceAll(input: readonly unknown[]): Promise<readonly BillingPreset[]> { return this.enqueue(async () => { const values = z.array(billingPresetSchema).max(1000).superRefine((items, context) => { const ids = new Set<string>(); items.forEach((item, index) => { if (ids.has(item.id)) context.addIssue({ code: 'custom', path: [index, 'id'], message: 'Duplicate billing preset' }); ids.add(item.id) }) }).parse(input); await this.repository.save({ schemaVersion: 1, presets: values }); return structuredClone(values) }) }
  private async load() { return await this.repository.load() ?? { schemaVersion: 1 as const, presets: [] } }
  private mutate<T>(operation: (presets: BillingPreset[]) => T): Promise<T> { return this.enqueue(async () => { const presets = [...(await this.load()).presets]; const result = operation(presets); await this.repository.save({ schemaVersion: 1, presets }); return structuredClone(result) }) }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> { const previous = queues.get(this.key) ?? Promise.resolve(); const current = previous.catch(() => undefined).then(operation); queues.set(this.key, current); void current.finally(() => { if (queues.get(this.key) === current) queues.delete(this.key) }).catch(() => undefined); return current }
}

export { BillingModelRepository as LocalBillingPresetRepository }
