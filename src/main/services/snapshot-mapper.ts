import { serializeDto, type JsonSafe } from '../../shared/ipc-contract'

export interface SnapshotDto { readonly revision: number; readonly at: string; readonly piles: JsonSafe }

export function mapSnapshot(value: unknown, revision: number, now = new Date()): SnapshotDto {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new RangeError('Snapshot revision must be non-negative')
  const result = { revision, at: now.toISOString(), piles: serializeDto(value) } as SnapshotDto
  return deepFreeze(result)
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
    Object.freeze(value)
  }
  return value
}
