export interface ManagedRuntime {
  start(): Promise<void>
  stop(): Promise<void>
  snapshot?(): unknown | undefined
}

export interface RuntimeManagerOptions {
  readonly create: (id: string) => ManagedRuntime
  readonly capacity?: number
  readonly snapshotIntervalMs?: number
  readonly onSnapshot?: (id: string, snapshot: unknown) => unknown
  readonly onObserverError?: (error: unknown) => unknown
}

export class RuntimeCapacityError extends Error {
  constructor(readonly capacity: number) {
    super(`At most ${capacity} pile runtimes may be started`)
    this.name = 'RuntimeCapacityError'
  }
}

export class RuntimeStoppingError extends Error {
  constructor() {
    super('Runtime manager is shutting down')
    this.name = 'RuntimeStoppingError'
  }
}

export class RuntimeManager {
  private readonly runtimes = new Map<string, ManagedRuntime>()
  private readonly starts = new Map<string, Promise<void>>()
  private readonly snapshotTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly operations = new Map<string, Promise<void>>()
  private readonly snapshotFlights = new Map<string, ManagedRuntime>()
  private readonly capacity: number
  private readonly snapshotIntervalMs: number
  private stoppingAll = false
  private stopAllFlight?: Promise<void>

  constructor(private readonly options: RuntimeManagerOptions) {
    this.capacity = options.capacity ?? 10
    this.snapshotIntervalMs = options.snapshotIntervalMs ?? 250
    if (!Number.isInteger(this.snapshotIntervalMs) || this.snapshotIntervalMs < 1) {
      throw new RangeError('Snapshot interval must be a positive integer')
    }
  }

  start(id: string): Promise<void> {
    if (this.stoppingAll) return Promise.reject(new RuntimeStoppingError())
    const active = this.starts.get(id)
    if (active && !this.operations.has(id)) return active
    return this.enqueue(id, async () => {
      if (this.runtimes.has(id)) return
      if (this.runtimes.size + this.starts.size >= this.capacity) {
        throw new RuntimeCapacityError(this.capacity)
      }
      const runtime = this.options.create(id)
      const flight = runtime.start().then(() => {
        this.runtimes.set(id, runtime)
        this.scheduleSnapshot(id, runtime)
      }).finally(() => this.starts.delete(id))
      this.starts.set(id, flight)
      return flight
    })
  }

  stop(id: string): Promise<void> {
    return this.enqueue(id, async () => {
      await this.starts.get(id)
      const runtime = this.runtimes.get(id)
      if (!runtime) return
      this.runtimes.delete(id)
      this.cancelSnapshot(id)
      await runtime.stop()
    })
  }

  stopAll(): Promise<void> {
    if (this.stopAllFlight) return this.stopAllFlight
    const flight = this.stopAllOnce()
    this.stopAllFlight = flight
    const clear = (): void => {
      if (this.stopAllFlight === flight) this.stopAllFlight = undefined
    }
    void flight.then(clear, clear)
    return flight
  }

  private async stopAllOnce(): Promise<void> {
    this.stoppingAll = true
    try {
      const operationResults = await Promise.allSettled([...this.operations.values()])
      const entries = [...this.runtimes.entries()]
      this.runtimes.clear()
      for (const id of this.snapshotTimers.keys()) this.cancelSnapshot(id)
      const stopResults = await Promise.allSettled(entries.map(([, runtime]) => runtime.stop()))
      const failures = [...operationResults, ...stopResults]
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(({ reason }) => reason)
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'Multiple runtime shutdown operations failed')
    } finally {
      this.stoppingAll = false
    }
  }

  get size(): number {
    return this.runtimes.size
  }

  private scheduleSnapshot(id: string, runtime: ManagedRuntime): void {
    if (!this.options.onSnapshot || !runtime.snapshot || this.runtimes.get(id) !== runtime) return
    this.cancelSnapshot(id, false)
    const timer = setTimeout(() => {
      this.snapshotTimers.delete(id)
      if (this.runtimes.get(id) !== runtime) return
      if (this.snapshotFlights.get(id) === runtime) {
        this.scheduleSnapshot(id, runtime)
        return
      }
      try {
        const snapshot = runtime.snapshot?.()
        if (snapshot !== undefined) {
          const result = this.options.onSnapshot?.(id, snapshot)
          if (isThenable(result)) {
            this.snapshotFlights.set(id, runtime)
            void Promise.resolve(result)
              .catch((error: unknown) => this.reportObserverError(error))
              .finally(() => {
                if (this.snapshotFlights.get(id) === runtime) this.snapshotFlights.delete(id)
              })
          }
        }
      } catch (error) {
        this.reportObserverError(error)
      }
      this.scheduleSnapshot(id, runtime)
    }, this.snapshotIntervalMs)
    this.snapshotTimers.set(id, timer)
  }

  private cancelSnapshot(id: string, dropFlight = true): void {
    const timer = this.snapshotTimers.get(id)
    if (timer) clearTimeout(timer)
    this.snapshotTimers.delete(id)
    if (dropFlight) this.snapshotFlights.delete(id)
  }

  private reportObserverError(error: unknown): void {
    try {
      const result = this.options.onObserverError?.(error)
      if (isThenable(result)) void Promise.resolve(result).catch(() => undefined)
    } catch { /* diagnostic observers are isolated */ }
  }

  private enqueue(id: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.operations.get(id) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(operation)
    this.operations.set(id, current)
    const cleanup = (): void => {
      if (this.operations.get(id) === current) this.operations.delete(id)
    }
    void current.then(cleanup, cleanup)
    return current
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
}
