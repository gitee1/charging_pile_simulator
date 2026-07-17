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
  initialize(signal?: AbortSignal): Promise<void>
  list(): readonly BillRetryState[]
  read(transactionKey: string): BillRetryState | undefined
  compareAndSet(next: BillRetryState, expected?: BillRetryState, signal?: AbortSignal): Promise<boolean>
  stageSettlement?(state: BillRetryState, signal?: AbortSignal): Promise<void>
  listStagedSettlements?(): readonly BillRetryState[]
  clearStagedSettlement?(transactionKey: string, signal?: AbortSignal): Promise<void>
  close?(signal?: AbortSignal): Promise<void>
}

const storeSchema = z.object({
  schemaVersion: z.literal(1),
  states: z.array(z.unknown()),
  stagedSettlements: z.array(z.unknown()).optional(),
}).superRefine(({ states, stagedSettlements = [] }, context) => {
  for (const [collection, values] of [['states', states], ['stagedSettlements', stagedSettlements]] as const) {
    for (const [index, state] of values.entries()) {
    try {
      deserializeBillRetryState(state)
    } catch (error) {
      context.addIssue({
        code: 'custom', path: [collection, index],
        message: error instanceof Error ? error.message : String(error),
      })
    }
    }
  }
})

type StoredBillRetries = {
  readonly schemaVersion: 1
  readonly states: SerializedBillRetryState[]
  readonly stagedSettlements: SerializedBillRetryState[]
}

function own(state: BillRetryState): BillRetryState {
  return deserializeBillRetryState(serializeBillRetryState(state))
}

function fingerprint(state: BillRetryState | undefined): string | undefined {
  return state === undefined ? undefined : JSON.stringify(serializeBillRetryState(state))
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error ? signal.reason : new Error('Bill retry mutation aborted')
}

export class InMemoryBillRetryRepository implements BillRetryRepository {
  protected owner: {
    readonly states: Map<string, BillRetryState>
    readonly stagedSettlements: Map<string, BillRetryState>
    operation: Promise<void>
  }

  constructor(owner?: {
    readonly states: Map<string, BillRetryState>
    readonly stagedSettlements: Map<string, BillRetryState>
    operation: Promise<void>
  }) {
    this.owner = owner ?? { states: new Map(), stagedSettlements: new Map(), operation: Promise.resolve() }
  }

  async initialize(signal?: AbortSignal): Promise<void> { this.assertOpen(); throwIfAborted(signal) }

  list(): readonly BillRetryState[] {
    this.assertOpen()
    return [...this.owner.states.values()].map(own)
  }

  read(transactionKey: string): BillRetryState | undefined {
    this.assertOpen()
    const state = this.owner.states.get(transactionKey)
    return state ? own(state) : undefined
  }

  compareAndSet(next: BillRetryState, expected?: BillRetryState, signal?: AbortSignal): Promise<boolean> {
    signal = this.mutationSignal(signal)
    try { this.assertOpen(); throwIfAborted(signal) } catch (error) { return Promise.reject(error) }
    const operation = this.owner.operation.then(async () => {
      this.assertOpen(); throwIfAborted(signal)
      const current = this.owner.states.get(next.transactionKey)
      if (fingerprint(current) !== fingerprint(expected)) return false
      await this.persist(
        new Map(this.owner.states).set(next.transactionKey, own(next)),
        this.owner.stagedSettlements, signal,
      )
      this.assertOpen(); throwIfAborted(signal)
      this.owner.states.set(next.transactionKey, own(next))
      return true
    })
    this.owner.operation = operation.then(() => undefined, () => undefined)
    return operation
  }

  stageSettlement(state: BillRetryState, signal?: AbortSignal): Promise<void> {
    signal = this.mutationSignal(signal)
    try { this.assertOpen(); throwIfAborted(signal) } catch (error) { return Promise.reject(error) }
    const operation = this.owner.operation.then(async () => {
      this.assertOpen(); throwIfAborted(signal)
      const staged = new Map(this.owner.stagedSettlements).set(state.transactionKey, own(state))
      await this.persist(this.owner.states, staged, signal)
      this.assertOpen(); throwIfAborted(signal)
      this.owner.stagedSettlements.set(state.transactionKey, own(state))
    })
    this.owner.operation = operation.then(() => undefined, () => undefined)
    return operation
  }

  listStagedSettlements(): readonly BillRetryState[] {
    this.assertOpen()
    return [...this.owner.stagedSettlements.values()].map(own)
  }

  clearStagedSettlement(transactionKey: string, signal?: AbortSignal): Promise<void> {
    signal = this.mutationSignal(signal)
    try { this.assertOpen(); throwIfAborted(signal) } catch (error) { return Promise.reject(error) }
    const operation = this.owner.operation.then(async () => {
      this.assertOpen(); throwIfAborted(signal)
      if (!this.owner.stagedSettlements.has(transactionKey)) return
      const staged = new Map(this.owner.stagedSettlements)
      staged.delete(transactionKey)
      await this.persist(this.owner.states, staged, signal)
      this.assertOpen(); throwIfAborted(signal)
      this.owner.stagedSettlements.delete(transactionKey)
    })
    this.owner.operation = operation.then(() => undefined, () => undefined)
    return operation
  }

  protected async persist(
    states: ReadonlyMap<string, BillRetryState>,
    stagedSettlements: ReadonlyMap<string, BillRetryState>,
    signal?: AbortSignal,
  ): Promise<void> { void states; void stagedSettlements; throwIfAborted(signal) }

  protected assertOpen(): void {}
  protected mutationSignal(signal?: AbortSignal): AbortSignal | undefined { return signal }
}

export class JsonBillRetryRepository extends InMemoryBillRetryRepository {
  // One normalized file path owns one in-process CAS queue. JsonRepository still
  // protects atomic file replacement, but this does not claim cross-process CAS.
  private static readonly owners = new Map<string, {
    readonly states: Map<string, BillRetryState>
    readonly stagedSettlements: Map<string, BillRetryState>
    operation: Promise<void>
    readonly repository: JsonRepository<typeof storeSchema>
    initialized: boolean
    initializeFlight?: Promise<void>
    references: number
  }>()
  private jsonOwner: (typeof JsonBillRetryRepository.owners) extends Map<string, infer O> ? O : never
  private readonly ownerKey: string
  private released = false
  private closeFlight?: Promise<void>
  private readonly lifecycle = new AbortController()

  static get ownerCount(): number { return this.owners.size }

  constructor(dataRoot: string, fileName = 'bill-retries.json') {
    const key = normalizeTargetKey(path.resolve(dataRoot, fileName), process.platform)
    let owner = JsonBillRetryRepository.owners.get(key)
    if (!owner) {
      owner = {
        states: new Map(), stagedSettlements: new Map(), operation: Promise.resolve(),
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

  override initialize(signal?: AbortSignal): Promise<void> {
    try { this.assertOpen(); throwIfAborted(signal) } catch (error) { return Promise.reject(error) }
    if (this.jsonOwner.initializeFlight) return this.jsonOwner.initializeFlight
    const prior = this.jsonOwner.operation
    const flight = (async () => {
      await prior
      this.assertOpen(); throwIfAborted(signal)
      if (this.jsonOwner.initialized) return
      const stored = await this.jsonOwner.repository.load()
      throwIfAborted(signal)
      this.jsonOwner.states.clear()
      this.jsonOwner.stagedSettlements.clear()
      if (stored) {
        for (const value of stored.states) {
          const state = deserializeBillRetryState(value)
          this.jsonOwner.states.set(state.transactionKey, state)
        }
        for (const value of stored.stagedSettlements ?? []) {
          const state = deserializeBillRetryState(value)
          this.jsonOwner.stagedSettlements.set(state.transactionKey, state)
        }
      }
      this.jsonOwner.initialized = true
    })()
    this.jsonOwner.initializeFlight = flight
    this.jsonOwner.operation = flight.then(() => undefined, () => undefined)
    const clear = (): void => {
      if (this.jsonOwner.initializeFlight === flight) this.jsonOwner.initializeFlight = undefined
    }
    void flight.then(clear, clear)
    return flight
  }

  async close(): Promise<void> {
    if (this.closeFlight) return this.closeFlight
    if (this.released) return
    this.lifecycle.abort(new Error('Bill retry repository is closed'))
    const owner = this.jsonOwner
    const barrier = owner.operation
    const closing = (async () => {
      await barrier
      owner.references -= 1
      this.released = true
      if (owner.references === 0 && JsonBillRetryRepository.owners.get(this.ownerKey) === owner) {
        JsonBillRetryRepository.owners.delete(this.ownerKey)
      }
    })()
    this.closeFlight = closing
    await closing
  }

  protected override assertOpen(): void {
    if (this.closeFlight || this.released) throw new Error('Bill retry repository is closed')
  }

  protected override mutationSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.lifecycle.signal]) : this.lifecycle.signal
  }

  protected override persist(
    states: ReadonlyMap<string, BillRetryState>,
    stagedSettlements: ReadonlyMap<string, BillRetryState>,
    signal?: AbortSignal,
  ): Promise<void> {
    const value: StoredBillRetries = {
      schemaVersion: 1,
      states: [...states.values()].map(serializeBillRetryState),
      stagedSettlements: [...stagedSettlements.values()].map(serializeBillRetryState),
    }
    return this.jsonOwner.repository.save(value, { signal })
  }
}
