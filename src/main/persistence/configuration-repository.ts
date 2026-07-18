import path from 'node:path'

import { z } from 'zod'

import { pileConfigSchema, pileListSchema, type PileConfig, type PileInput } from '../../core/domain/models'
import { JsonRepository } from './json-repository'

const documentSchema = z.object({ schemaVersion: z.literal(1), piles: pileListSchema.max(10) }).strict()
const queues = new Map<string, Promise<unknown>>()
const identityFields = new Set<keyof PileConfig>(['pileCode', 'pileType', 'gunCount', 'protocolVersion'])

export interface ConfigurationRepositoryOptions {
  readonly dataRoot: string
  readonly isStopped?: (pileCode: string) => boolean | Promise<boolean>
}

export class ConfigurationRepository {
  private readonly repository: JsonRepository<typeof documentSchema>
  private readonly key: string
  private readonly isStopped: NonNullable<ConfigurationRepositoryOptions['isStopped']>

  constructor(options: ConfigurationRepositoryOptions | string) {
    const normalized = typeof options === 'string' ? { dataRoot: options } : options
    this.key = path.normalize(path.resolve(normalized.dataRoot, 'configuration.json'))
    this.repository = new JsonRepository({ dataRoot: normalized.dataRoot, fileName: 'configuration.json', schema: documentSchema })
    this.isStopped = normalized.isStopped ?? (() => true)
  }

  async list(): Promise<readonly PileConfig[]> {
    return structuredClone((await this.load()).piles)
  }

  async get(pileCode: string): Promise<PileConfig | null> {
    const pile = (await this.load()).piles.find((candidate) => candidate.pileCode === pileCode)
    return pile ? structuredClone(pile) : null
  }

  create(input: PileInput): Promise<PileConfig> {
    return this.mutate(async (piles) => {
      const pile = pileConfigSchema.parse(input)
      if (piles.some((candidate) => candidate.pileCode === pile.pileCode)) throw new Error(`Duplicate pile code: ${pile.pileCode}`)
      if (piles.length >= 10) throw new RangeError('Pile configuration capacity is 10')
      piles.push(pile)
      return pile
    })
  }

  copy(sourcePileCode: string, input: { readonly pileCode?: string; readonly name?: string } | string): Promise<PileConfig> {
    return this.mutate(async (piles) => {
      const source = piles.find((candidate) => candidate.pileCode === sourcePileCode)
      if (!source) throw new Error(`Pile not found: ${sourcePileCode}`)
      if (piles.length >= 10) throw new RangeError('Pile configuration capacity is 10')
      const pileCode = typeof input === 'string' ? input : input.pileCode
      if (!pileCode) throw new TypeError('Copy requires a new pileCode')
      const copy = pileConfigSchema.parse({ ...source, pileCode })
      if (piles.some((candidate) => candidate.pileCode === copy.pileCode)) throw new Error(`Duplicate pile code: ${copy.pileCode}`)
      piles.push(copy)
      return copy
    })
  }

  update(pileCode: string, patch: Partial<PileInput>): Promise<PileConfig> {
    return this.mutate(async (piles) => {
      const index = piles.findIndex((candidate) => candidate.pileCode === pileCode)
      if (index < 0) throw new Error(`Pile not found: ${pileCode}`)
      const current = piles[index]
      const changesIdentity = Object.entries(patch).some(([field, value]) => identityFields.has(field as keyof PileConfig) && value !== current[field as keyof PileConfig])
      if (changesIdentity && !await this.isStopped(pileCode)) throw new Error('Pile identity may only be edited while stopped')
      const next = pileConfigSchema.parse({ ...current, ...patch })
      if (next.pileCode !== pileCode && piles.some((candidate, candidateIndex) => candidateIndex !== index && candidate.pileCode === next.pileCode))
        throw new Error(`Duplicate pile code: ${next.pileCode}`)
      piles[index] = next
      return next
    })
  }

  delete(pileCode: string): Promise<boolean> {
    return this.mutate(async (piles) => {
      const index = piles.findIndex((candidate) => candidate.pileCode === pileCode)
      if (index < 0) return false
      if (!await this.isStopped(pileCode)) throw new Error('Pile may only be deleted while stopped')
      piles.splice(index, 1)
      return true
    })
  }

  replaceAll(input: readonly PileInput[]): Promise<readonly PileConfig[]> {
    return this.enqueue(async () => {
      const validated = pileListSchema.max(10).parse(input)
      await this.repository.save({ schemaVersion: 1, piles: validated })
      return structuredClone(validated)
    })
  }

  private async load(): Promise<z.output<typeof documentSchema>> {
    return await this.repository.load() ?? { schemaVersion: 1, piles: [] }
  }

  private mutate<T>(operation: (piles: PileConfig[]) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const document = await this.load()
      const piles = [...document.piles]
      const result = await operation(piles)
      await this.repository.save({ schemaVersion: 1, piles })
      return structuredClone(result)
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const previous = queues.get(this.key) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(operation)
    queues.set(this.key, current)
    void current.finally(() => { if (queues.get(this.key) === current) queues.delete(this.key) }).catch(() => undefined)
    return current
  }
}
