import { randomUUID } from 'node:crypto'
import path from 'node:path'

import { z } from 'zod'

import { pileConfigSchema, pileListSchema, type PileConfig, type PileInput } from '../../core/domain/models'
import { MAX_CONFIGURED_PILES } from '../../core/domain/pile-fields'
import { JsonRepository } from './json-repository'

const storageKeySchema = z.string().regex(/^[A-Za-z0-9-]+$/)
const documentSchema = z.object({
  schemaVersion: z.literal(1),
  piles: pileListSchema,
  orderStorageKeys: z.record(z.string(), storageKeySchema).optional(),
}).strict()
const queues = new Map<string, Promise<unknown>>()
const identityFields = new Set<string>([
  'pileCode', 'pileType', 'protocolFamily', 'gunCount', 'protocolVersion',
  'portCount', 'moduleId', 'hardwareVersion', 'softwareId', 'softwareVersion', 'signal',
])

class PileConfigurationCapacityError extends RangeError {
  readonly code = 'CAPACITY_EXCEEDED'

  constructor() {
    super(`最多可配置 ${MAX_CONFIGURED_PILES} 台充电桩`)
  }
}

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

  async listWithOrderStorageKeys(): Promise<readonly { config: PileConfig; orderStorageKey: string }[]> {
    const document = await this.load()
    return document.piles.map((config) => ({
      config: structuredClone(config),
      orderStorageKey: document.orderStorageKeys?.[config.pileCode] ?? config.pileCode,
    }))
  }

  reorder(pileCodes: readonly string[]): Promise<readonly PileConfig[]> {
    return this.enqueue(async () => {
      const document = await this.load()
      const requested = [...pileCodes]
      const configuredCodes = new Set(document.piles.map(({ pileCode }) => pileCode))
      const requestedCodes = new Set(requested)
      if (
        requested.length !== document.piles.length ||
        requestedCodes.size !== requested.length ||
        requested.some((pileCode) => !configuredCodes.has(pileCode))
      ) {
        throw new Error('Pile order must include every configured pile exactly once')
      }
      const pilesByCode = new Map(document.piles.map((pile) => [pile.pileCode, pile]))
      const piles = requested.map((pileCode) => pilesByCode.get(pileCode)!)
      const orderStorageKeys = Object.fromEntries(piles.map((pile) => [
        pile.pileCode,
        document.orderStorageKeys?.[pile.pileCode] ?? pile.pileCode,
      ]))
      await this.repository.save({ schemaVersion: 1, piles, orderStorageKeys })
      return structuredClone(piles)
    })
  }

  create(input: PileInput): Promise<PileConfig> {
    return this.mutate(async (piles, orderStorageKeys) => {
      const pile = pileConfigSchema.parse(input)
      if (piles.some((candidate) => candidate.pileCode === pile.pileCode)) throw new Error(`Duplicate pile code: ${pile.pileCode}`)
      if (piles.length >= MAX_CONFIGURED_PILES) throw new PileConfigurationCapacityError()
      piles.push(pile)
      orderStorageKeys[pile.pileCode] = randomUUID()
      return pile
    })
  }

  copy(sourcePileCode: string, input: { readonly pileCode?: string; readonly name?: string } | string): Promise<PileConfig> {
    return this.mutate(async (piles, orderStorageKeys) => {
      const source = piles.find((candidate) => candidate.pileCode === sourcePileCode)
      if (!source) throw new Error(`Pile not found: ${sourcePileCode}`)
      if (piles.length >= MAX_CONFIGURED_PILES) throw new PileConfigurationCapacityError()
      const pileCode = typeof input === 'string' ? input : input.pileCode
      if (!pileCode) throw new TypeError('Copy requires a new pileCode')
      const copy = pileConfigSchema.parse({ ...source, pileCode })
      if (piles.some((candidate) => candidate.pileCode === copy.pileCode)) throw new Error(`Duplicate pile code: ${copy.pileCode}`)
      piles.push(copy)
      orderStorageKeys[copy.pileCode] = randomUUID()
      return copy
    })
  }

  update(pileCode: string, patch: Partial<PileInput>): Promise<PileConfig> {
    return this.mutate(async (piles, orderStorageKeys) => {
      const index = piles.findIndex((candidate) => candidate.pileCode === pileCode)
      if (index < 0) throw new Error(`Pile not found: ${pileCode}`)
      const current = piles[index]
      const changesIdentity = Object.entries(patch).some(([field, value]) => identityFields.has(field as keyof PileConfig) && value !== current[field as keyof PileConfig])
      if (changesIdentity && !await this.isStopped(pileCode)) throw new Error('Pile identity may only be edited while stopped')
      const next = pileConfigSchema.parse({ ...current, ...patch })
      if (next.pileCode !== pileCode && piles.some((candidate, candidateIndex) => candidateIndex !== index && candidate.pileCode === next.pileCode))
        throw new Error(`Duplicate pile code: ${next.pileCode}`)
      piles[index] = next
      if (next.pileCode !== pileCode) {
        orderStorageKeys[next.pileCode] = orderStorageKeys[pileCode] ?? pileCode
        delete orderStorageKeys[pileCode]
      }
      return next
    })
  }

  delete(pileCode: string): Promise<boolean> {
    return this.mutate(async (piles, orderStorageKeys) => {
      const index = piles.findIndex((candidate) => candidate.pileCode === pileCode)
      if (index < 0) return false
      if (!await this.isStopped(pileCode)) throw new Error('Pile may only be deleted while stopped')
      piles.splice(index, 1)
      delete orderStorageKeys[pileCode]
      return true
    })
  }

  replaceAll(input: readonly PileInput[]): Promise<readonly PileConfig[]> {
    return this.enqueue(async () => {
      const validated = pileListSchema.parse(input)
      const current = await this.load()
      const available = new Map(current.piles.map((pile) => [pile.pileCode, pile]))
      const storageKeys = Object.fromEntries(current.piles.map((pile) => [
        pile.pileCode,
        current.orderStorageKeys?.[pile.pileCode] ?? pile.pileCode,
      ]))
      const orderStorageKeys: Record<string, string> = {}
      for (const pile of validated) {
        const exact = available.get(pile.pileCode)
        if (exact) {
          orderStorageKeys[pile.pileCode] = storageKeys[exact.pileCode]
          available.delete(exact.pileCode)
        }
      }
      const unmatched = validated.filter((pile) => !orderStorageKeys[pile.pileCode])
      const matchesByPile = new Map(unmatched.map((pile) => [
        pile.pileCode,
        [...available.values()].filter((candidate) => samePileExceptCode(candidate, pile)),
      ]))
      for (const pile of unmatched) {
        const matches = matchesByPile.get(pile.pileCode) ?? []
        if (matches.length > 1) {
          throw new Error(`Ambiguous order ownership for pile ${pile.pileCode}: matches ${matches.map(({ pileCode }) => pileCode).join(', ')}`)
        }
        const previous = matches.length === 1 ? matches[0] : undefined
        if (previous) {
          const competitors = unmatched.filter((candidate) => matchesByPile.get(candidate.pileCode)?.some(({ pileCode }) => pileCode === previous.pileCode))
          if (competitors.length > 1) {
            throw new Error(`Ambiguous order ownership for pile ${previous.pileCode}: matches ${competitors.map(({ pileCode }) => pileCode).join(', ')}`)
          }
        }
        orderStorageKeys[pile.pileCode] = previous ? storageKeys[previous.pileCode] : randomUUID()
        if (previous) available.delete(previous.pileCode)
      }
      await this.repository.save({ schemaVersion: 1, piles: validated, orderStorageKeys })
      return structuredClone(validated)
    })
  }

  private async load(): Promise<z.output<typeof documentSchema>> {
    return await this.repository.load() ?? { schemaVersion: 1, piles: [], orderStorageKeys: {} }
  }

  private mutate<T>(operation: (piles: PileConfig[], orderStorageKeys: Record<string, string>) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const document = await this.load()
      const piles = [...document.piles]
      const orderStorageKeys = Object.fromEntries(piles.map((pile) => [
        pile.pileCode,
        document.orderStorageKeys?.[pile.pileCode] ?? pile.pileCode,
      ]))
      const result = await operation(piles, orderStorageKeys)
      await this.repository.save({ schemaVersion: 1, piles, orderStorageKeys })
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

function samePileExceptCode(left: PileConfig, right: PileConfig): boolean {
  const withoutCode = (pile: PileConfig) => Object.entries(pile).filter(([field]) => field !== 'pileCode')
  return JSON.stringify(withoutCode(left)) === JSON.stringify(withoutCode(right))
}
