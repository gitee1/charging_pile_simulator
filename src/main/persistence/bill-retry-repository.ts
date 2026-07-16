import { z } from 'zod'

import {
  deserializeBillRetryState,
  serializeBillRetryState,
  type BillRetryState,
  type SerializedBillRetryState,
} from '../../core/domain/bill-retry'
import { JsonRepository } from './json-repository'

export interface BillRetryRepository {
  initialize(): Promise<void>
  list(): readonly BillRetryState[]
  read(transactionKey: string): BillRetryState | undefined
  compareAndSet(next: BillRetryState, expected?: BillRetryState): Promise<boolean>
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
  protected readonly states = new Map<string, BillRetryState>()
  private operation = Promise.resolve()

  async initialize(): Promise<void> {}

  list(): readonly BillRetryState[] {
    return [...this.states.values()].map(own)
  }

  read(transactionKey: string): BillRetryState | undefined {
    const state = this.states.get(transactionKey)
    return state ? own(state) : undefined
  }

  compareAndSet(next: BillRetryState, expected?: BillRetryState): Promise<boolean> {
    const operation = this.operation.then(async () => {
      const current = this.states.get(next.transactionKey)
      if (fingerprint(current) !== fingerprint(expected)) return false
      await this.persist(new Map(this.states).set(next.transactionKey, own(next)))
      this.states.set(next.transactionKey, own(next))
      return true
    })
    this.operation = operation.then(() => undefined, () => undefined)
    return operation
  }

  protected async persist(states: ReadonlyMap<string, BillRetryState>): Promise<void> { void states }
}

export class JsonBillRetryRepository extends InMemoryBillRetryRepository {
  private readonly repository: JsonRepository<typeof storeSchema>
  private initialized = false

  constructor(dataRoot: string, fileName = 'bill-retries.json') {
    super()
    this.repository = new JsonRepository({ dataRoot, fileName, schema: storeSchema })
  }

  override async initialize(): Promise<void> {
    if (this.initialized) return
    const stored = await this.repository.load()
    this.states.clear()
    if (stored) {
      for (const value of stored.states) {
        const state = deserializeBillRetryState(value)
        this.states.set(state.transactionKey, state)
      }
    }
    this.initialized = true
  }

  protected override persist(states: ReadonlyMap<string, BillRetryState>): Promise<void> {
    const value: StoredBillRetries = {
      schemaVersion: 1,
      states: [...states.values()].map(serializeBillRetryState),
    }
    return this.repository.save(value)
  }
}
