import { z } from 'zod'
import path from 'node:path'

import {
  deserializeBillRetryState,
  serializeBillRetryState,
  type BillRetryState,
  type SerializedBillRetryState,
} from '../../core/domain/bill-retry'
import { JsonRepository } from './json-repository'
import { normalizeTargetKey } from './json-repository'

export interface BillRetryRepository {
  initialize(): Promise<void>
  list(): readonly BillRetryState[]
  read(transactionKey: string): BillRetryState | undefined
  compareAndSet(next: BillRetryState, expected?: BillRetryState): Promise<boolean>
  release?(): void
}

const storeSchema = z.object({
  schemaVersion: z.literal(1),
  states: z.array(z.unknown()),
}).superRefine(({ states }, context) => {
  for (const [index, state] of states.entries()) {
    try {
      deserializeBillRetryState(state)
    } catch (error) {
      context.addIssue({
        code: 'custom', path: ['states', index],
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
})

type StoredBillRetries = { readonly schemaVersion: 1; readonly states: SerializedBillRetryState[] }

function own(state: BillRetryState): BillRetryState {
  return deserializeBillRetryState(serializeBillRetryState(state))
}

function fingerprint(state: BillRetryState | undefined): string | undefined {
  return state === undefined ? undefined : JSON.stringify(serializeBillRetryState(state))
}

export class InMemoryBillRetryRepository implements BillRetryRepository {
  protected owner: {
    readonly states: Map<string, BillRetryState>
    operation: Promise<void>
  }

  constructor(owner?: { readonly states: Map<string, BillRetryState>; operation: Promise<void> }) {
    this.owner = owner ?? { states: new Map(), operation: Promise.resolve() }
  }

  async initialize(): Promise<void> {}

  list(): readonly BillRetryState[] {
    return [...this.owner.states.values()].map(own)
  }

  read(transactionKey: string): BillRetryState | undefined {
    const state = this.owner.states.get(transactionKey)
    return state ? own(state) : undefined
  }

  compareAndSet(next: BillRetryState, expected?: BillRetryState): Promise<boolean> {
    const operation = this.owner.operation.then(async () => {
      const current = this.owner.states.get(next.transactionKey)
      if (fingerprint(current) !== fingerprint(expected)) return false
      await this.persist(new Map(this.owner.states).set(next.transactionKey, own(next)))
      this.owner.states.set(next.transactionKey, own(next))
      return true
    })
    this.owner.operation = operation.then(() => undefined, () => undefined)
    return operation
  }

  protected async persist(states: ReadonlyMap<string, BillRetryState>): Promise<void> { void states }
}

export class JsonBillRetryRepository extends InMemoryBillRetryRepository {
  // One normalized file path owns one in-process CAS queue. JsonRepository still
  // protects atomic file replacement, but this does not claim cross-process CAS.
  private static readonly owners = new Map<string, {
    readonly states: Map<string, BillRetryState>
    operation: Promise<void>
    readonly repository: JsonRepository<typeof storeSchema>
    initialized: boolean
    initializeFlight?: Promise<void>
    references: number
  }>()
  private jsonOwner: (typeof JsonBillRetryRepository.owners) extends Map<string, infer O> ? O : never
  private readonly ownerKey: string
  private released = false

  static get ownerCount(): number { return this.owners.size }

  constructor(dataRoot: string, fileName = 'bill-retries.json') {
    const key = normalizeTargetKey(path.resolve(dataRoot, fileName), process.platform)
    let owner = JsonBillRetryRepository.owners.get(key)
    if (!owner) {
      owner = {
        states: new Map(), operation: Promise.resolve(),
        repository: new JsonRepository({ dataRoot, fileName, schema: storeSchema }),
        initialized: false,
        references: 0,
      }
      JsonBillRetryRepository.owners.set(key, owner)
    }
    owner.references += 1
    super(owner)
    this.jsonOwner = owner
    this.ownerKey = key
  }

  override initialize(): Promise<void> {
    this.acquire()
    if (this.jsonOwner.initialized) return Promise.resolve()
    if (this.jsonOwner.initializeFlight) return this.jsonOwner.initializeFlight
    const flight = (async () => {
      const stored = await this.jsonOwner.repository.load()
      this.jsonOwner.states.clear()
      if (stored) {
        for (const value of stored.states) {
          const state = deserializeBillRetryState(value)
          this.jsonOwner.states.set(state.transactionKey, state)
        }
      }
      this.jsonOwner.initialized = true
    })()
    this.jsonOwner.initializeFlight = flight
    const clear = (): void => {
      if (this.jsonOwner.initializeFlight === flight) this.jsonOwner.initializeFlight = undefined
    }
    void flight.then(clear, clear)
    return flight
  }

  release(): void {
    if (this.released) return
    this.released = true
    this.jsonOwner.references -= 1
    if (this.jsonOwner.references === 0 && JsonBillRetryRepository.owners.get(this.ownerKey) === this.jsonOwner) {
      JsonBillRetryRepository.owners.delete(this.ownerKey)
    }
  }

  private acquire(): void {
    if (!this.released) return
    let owner = JsonBillRetryRepository.owners.get(this.ownerKey)
    if (!owner) {
      owner = this.jsonOwner
      JsonBillRetryRepository.owners.set(this.ownerKey, owner)
    }
    owner.references += 1
    this.jsonOwner = owner
    this.owner = owner
    this.released = false
  }

  protected override persist(states: ReadonlyMap<string, BillRetryState>): Promise<void> {
    const value: StoredBillRetries = {
      schemaVersion: 1,
      states: [...states.values()].map(serializeBillRetryState),
    }
    return this.jsonOwner.repository.save(value)
  }
}
