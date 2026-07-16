export interface ManagedRuntime {
  start(): Promise<void>
  stop(): Promise<void>
  snapshot?(): unknown | undefined
}

export interface RuntimeManagerOptions {
  readonly create: (id: string) => ManagedRuntime
  readonly capacity?: number
  readonly snapshotIntervalMs?: number
  readonly onSnapshot?: (id: string, snapshot: unknown) => void
}

export class RuntimeCapacityError extends Error {
  constructor(readonly capacity: number) {
    super(`At most ${capacity} pile runtimes may be started`)
    this.name = 'RuntimeCapacityError'
  }
}

export class RuntimeManager {
  private readonly runtimes = new Map<string, ManagedRuntime>()
  private readonly starts = new Map<string, Promise<void>>()
  private readonly snapshotTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly capacity: number
  private readonly snapshotIntervalMs: number

  constructor(private readonly options: RuntimeManagerOptions) {
    this.capacity = options.capacity ?? 10
    this.snapshotIntervalMs = options.snapshotIntervalMs ?? 250
    if (!Number.isInteger(this.snapshotIntervalMs) || this.snapshotIntervalMs < 1) {
      throw new RangeError('Snapshot interval must be a positive integer')
    }
  }

  async start(id: string): Promise<void> {
    if (this.runtimes.has(id)) return
    const active = this.starts.get(id)
    if (active) return active
    if (this.runtimes.size + this.starts.size >= this.capacity) {
      throw new RuntimeCapacityError(this.capacity)
    }
    const runtime = this.options.create(id)
    const flight = runtime.start().then(
      () => {
        this.runtimes.set(id, runtime)
        this.scheduleSnapshot(id, runtime)
      },
      (error: unknown) => {
        throw error
      },
    ).finally(() => this.starts.delete(id))
    this.starts.set(id, flight)
    return flight
  }

  async stop(id: string): Promise<void> {
    await this.starts.get(id)
    const runtime = this.runtimes.get(id)
    if (!runtime) return
    this.runtimes.delete(id)
    this.cancelSnapshot(id)
    await runtime.stop()
  }

  async stopAll(): Promise<void> {
    const startResults = await Promise.allSettled([...this.starts.values()])
    const entries = [...this.runtimes.entries()]
    this.runtimes.clear()
    for (const id of this.snapshotTimers.keys()) this.cancelSnapshot(id)
    const stopResults = await Promise.allSettled(entries.map(([, runtime]) => runtime.stop()))
    const failures = [...startResults, ...stopResults]
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map(({ reason }) => reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'Multiple runtime shutdown operations failed')
  }

  get size(): number {
    return this.runtimes.size
  }

  private scheduleSnapshot(id: string, runtime: ManagedRuntime): void {
    if (!this.options.onSnapshot || !runtime.snapshot || this.runtimes.get(id) !== runtime) return
    this.cancelSnapshot(id)
    const timer = setTimeout(() => {
      this.snapshotTimers.delete(id)
      if (this.runtimes.get(id) !== runtime) return
      const snapshot = runtime.snapshot?.()
      if (snapshot !== undefined) this.options.onSnapshot?.(id, snapshot)
      this.scheduleSnapshot(id, runtime)
    }, this.snapshotIntervalMs)
    this.snapshotTimers.set(id, timer)
  }

  private cancelSnapshot(id: string): void {
    const timer = this.snapshotTimers.get(id)
    if (timer) clearTimeout(timer)
    this.snapshotTimers.delete(id)
  }
}
