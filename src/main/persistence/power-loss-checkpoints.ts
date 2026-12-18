import path from 'node:path'
import { z } from 'zod'

import {
  deserializeBillRetryState,
  serializeBillRetryState,
  type BillRetryState,
} from '../../core/domain/bill-retry'
import { JsonRepository, normalizeTargetKey } from './json-repository'

const checkpointSchema = z.object({
  schemaVersion: z.literal(1),
  checkpoints: z.array(z.unknown()),
}).superRefine(({ checkpoints }, context) => {
  for (const [index, value] of checkpoints.entries()) {
    try {
      const checkpoint = deserializeBillRetryState(value)
      if (checkpoint.bill.record.stopReason !== 0x83 || checkpoint.status !== 'pending' ||
        checkpoint.automaticAttempts !== 0 || checkpoint.manualAttempts !== 0) {
        throw new Error('Invalid power-loss bill checkpoint')
      }
    } catch (error) {
      context.addIssue({ code: 'custom', path: ['checkpoints', index], message: String(error) })
    }
  }
})

// Keep frequent meter writes separate from the potentially large order history.
export class JsonPowerLossCheckpoints {
  private static readonly operations = new Map<string, Promise<void>>()
  private readonly repository: JsonRepository<typeof checkpointSchema>
  private readonly key: string

  constructor(dataRoot: string) {
    const fileName = 'power-loss-checkpoints.json'
    this.repository = new JsonRepository({ dataRoot, fileName, schema: checkpointSchema })
    this.key = normalizeTargetKey(path.resolve(dataRoot, fileName), process.platform)
  }

  load(): Promise<readonly BillRetryState[]> {
    return this.enqueue(() => this.read())
  }

  save(checkpoints: readonly BillRetryState[], signal: AbortSignal): Promise<void> {
    if (checkpoints.length === 0) return Promise.resolve()
    return this.update((next) => {
      let changed = false
      for (const state of checkpoints) {
        const previous = next.get(state.transactionKey)
        if (previous && previous.bill.createdAt >= state.bill.createdAt) continue
        next.set(state.transactionKey, state)
        changed = true
      }
      return changed
    }, signal)
  }

  clear(transactionKeys: readonly string[], signal: AbortSignal): Promise<void> {
    if (transactionKeys.length === 0) return Promise.resolve()
    return this.update((next) => {
      let changed = false
      for (const key of transactionKeys) if (next.delete(key)) changed = true
      return changed
    }, signal)
  }

  private update(mutate: (next: Map<string, BillRetryState>) => boolean, signal: AbortSignal): Promise<void> {
    return this.enqueue(async () => {
      signal.throwIfAborted()
      const checkpoints = await this.read()
      const next = new Map(checkpoints.map((state) => [state.transactionKey, state]))
      if (mutate(next)) {
        await this.repository.save({ schemaVersion: 1, checkpoints: [...next.values()].map(serializeBillRetryState) }, { signal })
      }
    })
  }

  private async read(): Promise<BillRetryState[]> {
    const stored = await this.repository.load()
    return (stored?.checkpoints ?? []).map(deserializeBillRetryState)
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    // A replacement runtime must read after the previous runtime's final checkpoint.
    const operations = JsonPowerLossCheckpoints.operations
    const next = (operations.get(this.key) ?? Promise.resolve()).then(operation)
    const tail = next.then(() => undefined, () => undefined)
    operations.set(this.key, tail)
    void tail.then(() => { if (operations.get(this.key) === tail) operations.delete(this.key) })
    return next
  }
}
