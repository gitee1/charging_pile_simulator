import { appendFile, mkdir, open, readFile, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

import { z } from 'zod'

export type LogStream = 'events' | 'frames'
export interface BusinessLogEvent { readonly timestamp: number; readonly kind: string; readonly appendSequence?: number; readonly s?: number; readonly [key: string]: unknown }
export interface FrameLogEvent {
  readonly timestamp: number
  readonly pileId: string
  readonly gunId: string
  readonly direction: 'IN' | 'OUT'
  // Optional for backwards compatibility with frame files from older versions.
  readonly protocolFamily?: 'V16' | 'TWO_WHEEL'
  readonly protocolVersion?: number
  readonly sequence: number | null
  readonly type: number | null
  readonly parseResult: string
  readonly crc: string
  readonly hex: string
  readonly sensitiveRanges?: readonly {
    readonly offset: number
    readonly length: number
    readonly kind: 'CARD' | 'VIN'
  }[]
  readonly appendSequence?: number
  readonly s?: number
}
export interface SessionLogOptions {
  readonly dataRoot: string
  readonly maxBytes?: number
  readonly maxFiles?: number
  readonly retentionDays?: number
  readonly now?: () => number
  readonly scheduler?: SessionLogScheduler
}
export interface SessionLogScheduler {
  set(callback: () => void, delayMs: number): unknown
  clear(handle: unknown): void
}
export interface SessionLogAppendEvent {
  readonly stream: LogStream
  readonly entry: Record<string, unknown>
}
export type SessionLogAppendObserver = (event: SessionLogAppendEvent) => unknown

const sensitiveRangeSchema = z.object({
  offset: z.number().int().min(0), length: z.number().int().min(1), kind: z.enum(['CARD', 'VIN']),
}).strict()
export const frameLogEventSchema = z.object({
  timestamp: z.number().int().nonnegative(), pileId: z.string().min(1), gunId: z.string().min(1),
  direction: z.enum(['IN', 'OUT']), sequence: z.number().int().min(0).max(0xffff).nullable(),
  protocolFamily: z.enum(['V16', 'TWO_WHEEL']).optional(), protocolVersion: z.number().int().min(0).max(0xff).optional(),
  type: z.number().int().min(0).max(0xff).nullable(), parseResult: z.enum(['OK', 'FRAME_ERROR', 'MESSAGE_ERROR']),
  crc: z.enum(['VALID', 'INVALID', 'NOT_CHECKED']), hex: z.string().regex(/^(?:[0-9a-fA-F]{2})*$/),
  sensitiveRanges: z.array(sensitiveRangeSchema).optional(), appendSequence: z.number().int().positive().optional(), s: z.number().int().positive().optional(),
}).strict().superRefine((event, context) => {
  const bytes = event.hex.length / 2
  event.sensitiveRanges?.forEach((range, index) => {
    if (range.offset + range.length > bytes)
      context.addIssue({ code: 'custom', path: ['sensitiveRanges', index], message: 'Sensitive range exceeds frame bytes' })
  })
})
const businessLogEventSchema = z.object({
  timestamp: z.number().int().nonnegative(), kind: z.string().min(1), appendSequence: z.number().int().positive().optional(), s: z.number().int().positive().optional(),
}).passthrough()

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024
const DEFAULT_MAX_FILES = 10
const DAY_MS = 86_400_000

export class SessionLog {
  private _retentionDays: number
  private readonly directory: string
  private readonly maxBytes: number
  private readonly maxFiles: number
  private readonly now: () => number
  private readonly scheduler: SessionLogScheduler
  private readonly current: Partial<Record<LogStream, string>> = {}
  private readonly leases = new Map<string, number>()
  private readonly tails: Record<LogStream, Promise<void>> = { events: Promise.resolve(), frames: Promise.resolve() }
  private sequence = 0
  private appendSequence = 0
  private lastCleanupAt = Number.NEGATIVE_INFINITY
  private closed = false
  private dailyTimer?: unknown
  private dailyTask?: Promise<void>
  private _nextCleanupAt?: number
  private readonly appendObservers = new Set<SessionLogAppendObserver>()

  private constructor(options: SessionLogOptions) {
    this.directory = path.join(options.dataRoot, 'logs')
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES
    this._retentionDays = options.retentionDays ?? 30
    this.now = options.now ?? Date.now
    this.scheduler = options.scheduler ?? {
      set(callback, delayMs) {
        const timer = setTimeout(callback, delayMs)
        timer.unref()
        return timer
      },
      clear(handle) { clearTimeout(handle as ReturnType<typeof setTimeout>) },
    }
    if (!Number.isInteger(this._retentionDays) || this._retentionDays < 1 || this._retentionDays > 365)
      throw new RangeError('retentionDays must be an integer from 1 to 365')
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes < 1) throw new RangeError('maxBytes must be positive')
    if (!Number.isInteger(this.maxFiles) || this.maxFiles < 1) throw new RangeError('maxFiles must be positive')
  }

  static async open(options: SessionLogOptions): Promise<SessionLog> {
    const log = new SessionLog(options)
    await mkdir(log.directory, { recursive: true })
    await log.cleanupRetention()
    await log.recoverAppendSequence()
    log.startDailyCleanup()
    return log
  }

  appendBusinessEvent(event: BusinessLogEvent | Record<string, unknown>): Promise<void> {
    const parsed = businessLogEventSchema.safeParse(event)
    if (!parsed.success) return Promise.reject(new TypeError(`Invalid business log event: ${parsed.error.message}`))
    return this.append('events', parsed.data)
  }
  appendFrameEvent(event: FrameLogEvent): Promise<void> {
    const parsed = frameLogEventSchema.safeParse(event)
    if (!parsed.success) return Promise.reject(new TypeError(`Invalid frame log event: ${parsed.error.message}`))
    return this.append('frames', parsed.data)
  }

  subscribeAppend(observer: SessionLogAppendObserver): () => void {
    this.appendObservers.add(observer)
    return () => { this.appendObservers.delete(observer) }
  }

  currentFile(stream: LogStream): string | undefined { return this.current[stream] }
  get retentionDays(): number { return this._retentionDays }
  get nextCleanupAt(): number | undefined { return this._nextCleanupAt }

  updateRetentionDays(days: number): void {
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw new RangeError('retentionDays must be an integer from 1 to 365')
    this._retentionDays = days
  }

  leaseFiles(fileNames: readonly string[]): () => void {
    const safeNames = fileNames.map((name) => path.basename(name))
    for (const name of safeNames) this.leases.set(name, (this.leases.get(name) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      for (const name of safeNames) {
        const remaining = (this.leases.get(name) ?? 1) - 1
        if (remaining === 0) this.leases.delete(name)
        else this.leases.set(name, remaining)
      }
    }
  }

  async listFiles(stream?: LogStream): Promise<string[]> {
    const names = await readdir(this.directory)
    return names.filter((name) => !stream || name.startsWith(`${stream}-`)).sort()
  }

  async readFileText(fileName: string): Promise<string> {
    const name = path.basename(fileName)
    if (name !== fileName || !/^(events|frames)-.+\.jsonl$/.test(name)) throw new TypeError('Invalid log file name')
    return readFile(path.join(this.directory, name), 'utf8')
  }

  async readTailLines(fileName: string, maxLines: number): Promise<readonly { line: number; text: string }[]> {
    if (!Number.isInteger(maxLines) || maxLines < 1) throw new RangeError('maxLines must be positive')
    const name = path.basename(fileName)
    const handle = await open(path.join(this.directory, name), 'r')
    try {
      const size = (await handle.stat()).size
      let position = size
      let carry = ''
      const lines: { line: number; text: string }[] = []
      while (position > 0 && lines.length < maxLines) {
        const start = Math.max(0, position - 4096)
        const buffer = Buffer.alloc(position - start)
        await handle.read(buffer, 0, buffer.length, start)
        position = start
        const parts = `${buffer.toString('utf8')}${carry}`.split('\n')
        carry = parts.shift() ?? ''
        for (let index = parts.length - 1; index >= 0 && lines.length < maxLines; index -= 1) {
          if (parts[index] === '') continue
          lines.push({ line: lines.length + 1, text: parts[index] })
        }
      }
      if (lines.length < maxLines && carry) lines.push({ line: lines.length + 1, text: carry })
      return lines
    } finally { await handle.close() }
  }

  async readLines(stream: LogStream, fileNames?: readonly string[]): Promise<Record<string, unknown>[]> {
    const names = fileNames ? [...fileNames] : await this.listFiles(stream)
    const records: Record<string, unknown>[] = []
    for (const name of names) {
      const text = await readFile(path.join(this.directory, path.basename(name)), 'utf8')
      for (const line of text.split('\n')) if (line) {
        const value = JSON.parse(line) as Record<string, unknown>
        const parsed = stream === 'frames' ? frameLogEventSchema.safeParse(value) : businessLogEventSchema.safeParse(value)
        if (!parsed.success) throw new TypeError(`Invalid ${stream === 'frames' ? 'frame' : 'business'} log in ${name}: ${parsed.error.message}`)
        records.push(parsed.data as Record<string, unknown>)
      }
    }
    return records
  }

  async cleanupIfDue(): Promise<boolean> {
    if (this.now() - this.lastCleanupAt < DAY_MS) return false
    await this.cleanupRetention()
    return true
  }

  async cleanupRetention(): Promise<void> {
    const names = await readdir(this.directory)
    const cutoff = this.now() - this.retentionDays * DAY_MS
    for (const name of names) {
      if (!/^(events|frames)-.+\.jsonl$/.test(name) || this.isProtected(name)) continue
      const filePath = path.join(this.directory, name)
      if ((await stat(filePath)).mtimeMs < cutoff) await unlink(filePath)
    }
    await this.enforceFileLimit('events')
    await this.enforceFileLimit('frames')
    this.lastCleanupAt = this.now()
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.dailyTimer !== undefined) this.scheduler.clear(this.dailyTimer)
    this.dailyTimer = undefined
    this._nextCleanupAt = undefined
    await this.dailyTask
    await Promise.all(Object.values(this.tails))
    delete this.current.events
    delete this.current.frames
  }

  startDailyCleanup(): void {
    if (this.closed || this.dailyTimer !== undefined || this.dailyTask !== undefined) return
    this._nextCleanupAt = this.now() + DAY_MS
    this.dailyTimer = this.scheduler.set(() => {
      this.dailyTimer = undefined
      this._nextCleanupAt = undefined
      const task = this.cleanupRetention().finally(() => {
        if (this.dailyTask === task) this.dailyTask = undefined
        if (!this.closed) this.startDailyCleanup()
      })
      this.dailyTask = task
      void task.catch(() => undefined)
    }, DAY_MS)
  }

  private append(stream: LogStream, event: object): Promise<void> {
    if (this.closed) return Promise.reject(new Error('Session log is closed'))
    const sequenced = { ...event, s: ++this.appendSequence }
    const line = `${JSON.stringify(sequenced)}\n`
    const bytes = Buffer.byteLength(line)
    if (bytes > this.maxBytes) return Promise.reject(new RangeError('A JSONL record exceeds maxBytes'))
    const operation = this.tails[stream].then(async () => {
      let filePath = this.current[stream]
      if (!filePath) filePath = this.current[stream] = this.nextFile(stream)
      let size = 0
      try { size = (await stat(filePath)).size } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (size > 0 && size + bytes > this.maxBytes) filePath = this.current[stream] = this.nextFile(stream)
      await appendFile(filePath, line, 'utf8')
      await this.enforceFileLimit(stream)
      this.notifyAppend({ stream, entry: sequenced })
    })
    this.tails[stream] = operation.catch(() => undefined)
    return operation
  }

  private notifyAppend(event: SessionLogAppendEvent): void {
    for (const observer of this.appendObservers) {
      try { void Promise.resolve(observer(event)).catch(() => undefined) } catch { /* append observers are diagnostic */ }
    }
  }

  private async recoverAppendSequence(): Promise<void> {
    for (const name of await this.listFiles()) {
      let text: string
      try { text = await readFile(path.join(this.directory, name), 'utf8') } catch { continue }
      for (const line of text.split('\n')) {
        if (!line) continue
        try {
          const value = JSON.parse(line) as { appendSequence?: unknown; s?: unknown }
          const sequence = typeof value.s === 'number' ? value.s : value.appendSequence
          if (typeof sequence === 'number' && Number.isSafeInteger(sequence)) this.appendSequence = Math.max(this.appendSequence, sequence)
        } catch { /* malformed evidence is isolated by query */ }
      }
    }
  }

  private nextFile(stream: LogStream): string {
    this.sequence += 1
    return path.join(this.directory, `${stream}-${String(this.now()).padStart(16, '0')}-${String(this.sequence).padStart(6, '0')}.jsonl`)
  }
  private isProtected(name: string): boolean {
    return this.leases.has(name) || Object.values(this.current).some((file) => file && path.basename(file) === name)
  }
  private async enforceFileLimit(stream: LogStream): Promise<void> {
    const names = (await readdir(this.directory)).filter((name) => name.startsWith(`${stream}-`) && name.endsWith('.jsonl')).sort()
    let excess = names.length - this.maxFiles
    for (const name of names) {
      if (excess <= 0) break
      if (this.isProtected(name)) continue
      await unlink(path.join(this.directory, name))
      excess -= 1
    }
  }
}

export const SENSITIVE_FRAME_LAYOUTS: Readonly<Record<number, {
  readonly minimumFullFrameLength: number
  readonly requiredRanges: NonNullable<FrameLogEvent['sensitiveRanges']>
}>> = {
  0x15: { minimumFullFrameLength: 81, requiredRanges: [{ offset: 54, length: 17, kind: 'VIN' }] },
  0x31: { minimumFullFrameLength: 59, requiredRanges: [{ offset: 16, length: 8, kind: 'CARD' }, { offset: 40, length: 17, kind: 'VIN' }] },
  0x32: { minimumFullFrameLength: 46, requiredRanges: [{ offset: 30, length: 8, kind: 'CARD' }] },
  0x34: { minimumFullFrameLength: 52, requiredRanges: [{ offset: 30, length: 8, kind: 'CARD' }, { offset: 38, length: 8, kind: 'CARD' }] },
  0x3b: { minimumFullFrameLength: 166, requiredRanges: [{ offset: 130, length: 17, kind: 'VIN' }, { offset: 156, length: 8, kind: 'CARD' }] },
  0x41: { minimumFullFrameLength: 24, requiredRanges: [{ offset: 13, length: 8, kind: 'CARD' }] },
  0x42: { minimumFullFrameLength: 28, requiredRanges: [{ offset: 14, length: 8, kind: 'CARD' }] },
}

export function sensitiveRangesForFrame(type: number | null, hex: string): FrameLogEvent['sensitiveRanges'] {
  const ranges = type === null ? undefined : SENSITIVE_FRAME_LAYOUTS[type]?.requiredRanges
  if (!ranges) return undefined
  const bytes = hex.length / 2
  return ranges.filter((range) => range.offset + range.length <= bytes)
}
