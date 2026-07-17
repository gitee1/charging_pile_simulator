import { appendFile, mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

export type LogStream = 'events' | 'frames'
export interface BusinessLogEvent { readonly timestamp: number; readonly kind: string; readonly [key: string]: unknown }
export interface FrameLogEvent {
  readonly timestamp: number
  readonly direction: 'IN' | 'OUT'
  readonly sequence: number
  readonly type: number
  readonly parseResult: string
  readonly crc: string
  readonly hex: string
  readonly sensitiveRanges?: readonly {
    readonly offset: number
    readonly length: number
    readonly kind: 'CARD' | 'VIN'
  }[]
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

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024
const DEFAULT_MAX_FILES = 10
const DAY_MS = 86_400_000

export class SessionLog {
  readonly retentionDays: number
  private readonly directory: string
  private readonly maxBytes: number
  private readonly maxFiles: number
  private readonly now: () => number
  private readonly scheduler: SessionLogScheduler
  private readonly current: Partial<Record<LogStream, string>> = {}
  private readonly leases = new Map<string, number>()
  private readonly tails: Record<LogStream, Promise<void>> = { events: Promise.resolve(), frames: Promise.resolve() }
  private sequence = 0
  private lastCleanupAt = Number.NEGATIVE_INFINITY
  private closed = false
  private dailyTimer?: unknown
  private dailyTask?: Promise<void>

  private constructor(options: SessionLogOptions) {
    this.directory = path.join(options.dataRoot, 'logs')
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES
    this.retentionDays = options.retentionDays ?? 30
    this.now = options.now ?? Date.now
    this.scheduler = options.scheduler ?? {
      set(callback, delayMs) {
        const timer = setTimeout(callback, delayMs)
        timer.unref()
        return timer
      },
      clear(handle) { clearTimeout(handle as ReturnType<typeof setTimeout>) },
    }
    if (!Number.isInteger(this.retentionDays) || this.retentionDays < 1 || this.retentionDays > 365)
      throw new RangeError('retentionDays must be an integer from 1 to 365')
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes < 1) throw new RangeError('maxBytes must be positive')
    if (!Number.isInteger(this.maxFiles) || this.maxFiles < 1) throw new RangeError('maxFiles must be positive')
  }

  static async open(options: SessionLogOptions): Promise<SessionLog> {
    const log = new SessionLog(options)
    await mkdir(log.directory, { recursive: true })
    await log.cleanupRetention()
    log.startDailyCleanup()
    return log
  }

  appendBusinessEvent(event: BusinessLogEvent | Record<string, unknown>): Promise<void> {
    return this.append('events', event)
  }
  appendFrameEvent(event: FrameLogEvent): Promise<void> { return this.append('frames', event) }

  currentFile(stream: LogStream): string | undefined { return this.current[stream] }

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

  async readLines(stream: LogStream, fileNames?: readonly string[]): Promise<Record<string, unknown>[]> {
    const names = fileNames ? [...fileNames] : await this.listFiles(stream)
    const records: Record<string, unknown>[] = []
    for (const name of names) {
      const text = await readFile(path.join(this.directory, path.basename(name)), 'utf8')
      for (const line of text.split('\n')) if (line) records.push(JSON.parse(line) as Record<string, unknown>)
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
    await this.dailyTask
    await Promise.all(Object.values(this.tails))
    delete this.current.events
    delete this.current.frames
  }

  startDailyCleanup(): void {
    if (this.closed || this.dailyTimer !== undefined || this.dailyTask !== undefined) return
    this.dailyTimer = this.scheduler.set(() => {
      this.dailyTimer = undefined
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
    const line = `${JSON.stringify(event)}\n`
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
    })
    this.tails[stream] = operation.catch(() => undefined)
    return operation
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
