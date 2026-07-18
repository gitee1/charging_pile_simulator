import { createHash } from 'node:crypto'

import type { LogStream, SessionLog } from '../persistence/session-log'

export interface LogQuery {
  readonly pageSize: number
  readonly cursor?: string
  readonly pileId?: string
  readonly gunId?: string
  readonly type?: number | string
  readonly direction?: 'in' | 'out' | 'IN' | 'OUT'
  readonly error?: boolean
  readonly from?: number
  readonly to?: number
  readonly keyword?: string
}
export interface MalformedLogLine { readonly file: string; readonly line: number; readonly tailRelativeLine: number; readonly reason: string }
export interface LogQueryResult {
  readonly items: readonly Record<string, unknown>[]
  readonly nextCursor?: string
  readonly malformed: readonly MalformedLogLine[]
  readonly rolledFileCount: number
}
export interface LogQueryServiceOptions { readonly onFileRead?: (fileName: string) => void }

interface Cursor { readonly offset: number; readonly fingerprint: string }
interface Candidate { readonly value: Record<string, unknown>; readonly timestamp: number; readonly appendSequence: number }

export class LogQueryService {
  constructor(private readonly sessionLog: SessionLog, private readonly options: LogQueryServiceOptions = {}) {}

  async query(input: LogQuery): Promise<LogQueryResult> {
    if (!Number.isInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 500) throw new RangeError('pageSize must be from 1 to 500')
    if (input.from !== undefined && (!Number.isSafeInteger(input.from) || input.from < 0)) throw new RangeError('from must be a timestamp')
    if (input.to !== undefined && (!Number.isSafeInteger(input.to) || input.to < 0)) throw new RangeError('to must be a timestamp')
    if (input.from !== undefined && input.to !== undefined && input.from > input.to) throw new RangeError('from must not exceed to')
    const fingerprint = this.fingerprint(input)
    const offset = input.cursor ? this.decodeCursor(input.cursor, fingerprint).offset : 0
    const eventFiles = (await this.sessionLog.listFiles('events')).reverse()
    const frameFiles = (await this.sessionLog.listFiles('frames')).reverse()
    const allFiles = [...eventFiles, ...frameFiles]
    const release = this.sessionLog.leaseFiles(allFiles)
    const malformed: MalformedLogLine[] = []
    try {
      const events = this.records('events', eventFiles, malformed)
      const frames = this.records('frames', frameFiles, malformed)
      let event = await events.next()
      let frame = await frames.next()
      const items: Record<string, unknown>[] = []
      let matched = 0
      while (!event.done || !frame.done) {
        const takeEvent = frame.done || (!event.done && event.value.appendSequence >= frame.value.appendSequence)
        const selected = takeEvent ? event.value : frame.value
        if (takeEvent) event = await events.next()
        else frame = await frames.next()
        if (!this.matches(selected.value, input)) continue
        if (matched++ < offset) continue
        items.push(selected.value)
        if (items.length > input.pageSize) break
      }
      const hasMore = items.length > input.pageSize
      if (hasMore) items.pop()
      return {
        items,
        ...(hasMore ? { nextCursor: this.encodeCursor({ offset: offset + items.length, fingerprint }) } : {}),
        malformed,
        rolledFileCount: allFiles.length,
      }
    } finally { release() }
  }

  async retentionStatus(): Promise<{ days: number; nextCleanupAt: number }> {
    return { days: this.sessionLog.retentionDays, nextCleanupAt: this.sessionLog.nextCleanupAt ?? Date.now() + 86_400_000 }
  }

  async updateRetention(days: number): Promise<{ days: number; nextCleanupAt: number }> {
    this.sessionLog.updateRetentionDays(days)
    await this.sessionLog.cleanupRetention()
    return this.retentionStatus()
  }

  private async *records(stream: LogStream, files: readonly string[], malformed: MalformedLogLine[]): AsyncGenerator<Candidate> {
    for (const file of files) {
      this.options.onFileRead?.(file)
      let consumed = 0
      while (true) {
        const lines = await this.sessionLog.readTailLines(file, consumed + 1)
        if (lines.length <= consumed) break
        const line = lines[consumed].text
        const lineNumber = lines[consumed].line
        consumed += 1
        if (!line) continue
        try {
          const value = JSON.parse(line) as unknown
          if (!value || typeof value !== 'object' || Array.isArray(value) || !Number.isSafeInteger((value as Record<string, unknown>).timestamp))
            throw new TypeError('Log entry must be an object with an integer timestamp')
          const record = value as Record<string, unknown>
          const appendSequence = typeof record.appendSequence === 'number' ? Number(record.appendSequence) : typeof record.s === 'number' ? Number(record.s) : 0
          if (record.appendSequence === undefined && appendSequence > 0) record.appendSequence = appendSequence
          yield { value: record, timestamp: (value as { timestamp: number }).timestamp, appendSequence }
        } catch (error) {
          malformed.push({ file, line: lineNumber, tailRelativeLine: lineNumber, reason: error instanceof Error ? error.message : String(error) })
        }
      }
    }
    void stream
  }

  private matches(value: Record<string, unknown>, input: LogQuery): boolean {
    const direction = typeof value.direction === 'string' ? value.direction.toLowerCase() : undefined
    const error = value.error === true || direction === 'error' || value.parseResult === 'FRAME_ERROR' || value.parseResult === 'MESSAGE_ERROR' || (typeof value.kind === 'string' && value.kind.toLowerCase().includes('error'))
    if (input.pileId !== undefined && value.pileId !== input.pileId) return false
    if (input.gunId !== undefined && value.gunId !== input.gunId) return false
    if (input.type !== undefined && String(value.type) !== String(input.type)) return false
    if (input.direction !== undefined && direction !== input.direction.toLowerCase()) return false
    if (input.error !== undefined && error !== input.error) return false
    const timestamp = value.timestamp as number
    if (input.from !== undefined && timestamp < input.from) return false
    if (input.to !== undefined && timestamp > input.to) return false
    if (input.keyword !== undefined && !JSON.stringify(value).toLowerCase().includes(input.keyword.toLowerCase())) return false
    return true
  }

  private fingerprint(input: LogQuery): string {
    const { pageSize, cursor, ...filters } = input
    void pageSize
    void cursor
    return createHash('sha256').update(JSON.stringify(filters)).digest('base64url').slice(0, 16)
  }
  private encodeCursor(cursor: Cursor): string { return Buffer.from(JSON.stringify(cursor)).toString('base64url') }
  private decodeCursor(encoded: string, fingerprint: string): Cursor {
    try {
      const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Cursor
      if (!Number.isSafeInteger(value.offset) || value.offset < 0 || value.fingerprint !== fingerprint) throw new Error('mismatch')
      return value
    } catch { throw new TypeError('Invalid or mismatched log cursor') }
  }
}
