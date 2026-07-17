import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'

import type { BillingModel } from '../../../src/core/billing/model'
import { createBillRetryState } from '../../../src/core/domain/bill-retry'
import type { BillRecord } from '../../../src/core/domain/gun-machine'
import {
  createGunCode, createLossPercent, createModelCode, createPileCode, createRawRate,
  transactionConfirmationCodec,
} from '../../../src/core/protocol/messages'
import {
  InMemoryBillRetryRepository,
  JsonBillRetryRepository,
  type BillRetryRepository,
} from '../../../src/main/persistence/bill-retry-repository'
import { JsonRepository } from '../../../src/main/persistence/json-repository'
import { PileRuntime } from '../../../src/main/runtime/pile-runtime'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

const pileCode = createPileCode('00123456789012')
const gunCode = createGunCode('01')
const model: BillingModel = {
  modelCode: createModelCode('0001'),
  sharpElectricityRate: createRawRate(1n), sharpServiceRate: createRawRate(1n),
  peakElectricityRate: createRawRate(1n), peakServiceRate: createRawRate(1n),
  flatElectricityRate: createRawRate(1n), flatServiceRate: createRawRate(1n),
  valleyElectricityRate: createRawRate(1n), valleyServiceRate: createRawRate(1n),
  lossPercent: createLossPercent(0), periods: Array(48).fill(0) as never,
}

function bill(createdAt: number): BillRecord {
  const empty = { priceHundredThousandths: 1n, energyTenThousandths: 0n, lossEnergyTenThousandths: 0n, amountTenThousandths: 0n }
  return {
    createdAt, clockOffsetMs: 0, model,
    record: {
      transactionId: Buffer.from('20260716120000000000000000000001', 'hex'), pileCode, gunCode,
      startTime: new Date(createdAt - 1_000), endTime: new Date(createdAt),
      sharp: empty, peak: empty, flat: empty, valley: empty,
      meterStartTenThousandths: 0n, meterEndTenThousandths: 0n,
      totalEnergyTenThousandths: 0n, totalLossEnergyTenThousandths: 0n,
      totalAmountTenThousandths: 0n, vin: '', transactionType: 1,
      transactionTime: new Date(createdAt), stopReason: 0x45, physicalCard: Buffer.alloc(8),
    },
  }
}

describe('bill retry runtime persistence', () => {
  it('keeps fallback transport startup pending through synchronous online recovery', async () => {
    let releaseVerification!: () => void
    const verificationGate = new Promise<void>((resolve) => { releaseVerification = resolve })
    class Transport extends EventEmitter {
      verificationStarted = false
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> {
        if (type === 0x05) {
          this.verificationStarted = true
          await verificationGate
        }
        return 0
      }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
    })

    const starting = runtime.start()
    await expect.poll(() => transport.verificationStarted).toBe(true)
    let settled = false
    void starting.finally(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)

    releaseVerification()
    await starting
    await runtime.stop()
  })

  it('fences a fallback online recovery CAS after runtime shutdown times out', async () => {
    vi.useFakeTimers()
    try {
      let blockPersist = false
      let releasePersist!: () => void
      let markPersistStarted!: () => void
      const persistStarted = new Promise<void>((resolve) => { markPersistStarted = resolve })
      const persistGate = new Promise<void>((resolve) => { releasePersist = resolve })
      class DeferredRepository extends InMemoryBillRetryRepository {
        protected override async persist(
          states: Parameters<InMemoryBillRetryRepository['persist']>[0],
          staged: Parameters<InMemoryBillRetryRepository['persist']>[1],
          signal?: AbortSignal,
        ): Promise<void> {
          void states; void staged; void signal
          if (!blockPersist) return
          markPersistStarted()
          await persistGate
        }
      }
      class Transport extends EventEmitter {
        async start(): Promise<void> { this.emit('online') }
        async stop(): Promise<void> {}
        async writeActive(): Promise<number> { return 0 }
        async writeResponse(): Promise<void> {}
      }
      const repository = new DeferredRepository()
      const pending = createBillRetryState(bill(Date.now() - 10_000), 'COMBINED')
      await repository.compareAndSet(pending, undefined)
      blockPersist = true
      const events: unknown[] = []
      const runtime = new PileRuntime({
        pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
        transport: new Transport(), billRetryRepository: repository, shutdownTimeoutMs: 100,
        protocolEventSink: { append: (event) => { events.push(event) } },
      })
      const starting = runtime.start().then(() => 'RESOLVED', () => 'REJECTED')
      await persistStarted
      const stopping = runtime.stop().then(() => 'RESOLVED', () => 'REJECTED')
      await vi.advanceTimersByTimeAsync(100)
      expect(await stopping).toBe('REJECTED')
      const eventsAtClose = events.length

      releasePersist()
      await vi.advanceTimersByTimeAsync(0)
      expect(await starting).toBe('REJECTED')
      expect(repository.read(pending.transactionKey)).toEqual(pending)
      expect(events).toHaveLength(eventsAtClose)
      expect(runtime.billTimerCount).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shares one same-process owner for repositories targeting the same file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-bill-owner-'))
    roots.push(root)
    const left = new JsonBillRetryRepository(root)
    const right = new JsonBillRetryRepository(root)
    await Promise.all([right.initialize(), left.initialize()])
    const state = createBillRetryState(bill(Date.now()), 'COMBINED')
    const [createdLeft, createdRight] = await Promise.all([
      left.compareAndSet(state, undefined),
      right.compareAndSet(state, undefined),
    ])
    expect([createdLeft, createdRight].sort()).toEqual([false, true])
    expect(right.read(state.transactionKey)).toEqual(left.read(state.transactionKey))
    await left.close()
    await right.close()
  })

  it('reference-counts shared JSON owners and releases the final path owner', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-bill-owner-release-'))
    roots.push(root)
    const before = JsonBillRetryRepository.ownerCount
    const left = new JsonBillRetryRepository(root)
    const right = new JsonBillRetryRepository(root)
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    await left.close()
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    await right.initialize()
    await right.close()
    expect(JsonBillRetryRepository.ownerCount).toBe(before)
    await expect(left.initialize()).rejects.toThrow(/closed/i)
    expect(JsonBillRetryRepository.ownerCount).toBe(before)
  })

  it('returns rejected promises instead of throwing synchronously for mutations after close', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-bill-owner-closed-mutations-'))
    roots.push(root)
    const repository = new JsonBillRetryRepository(root)
    const state = createBillRetryState(bill(Date.now()), 'COMBINED')
    await repository.close()

    for (const mutate of [
      () => repository.compareAndSet(state, undefined),
      () => repository.stageSettlement(state),
      () => repository.clearStagedSettlement(state.transactionKey),
    ]) {
      let result: Promise<unknown> | undefined
      expect(() => { result = mutate() }).not.toThrow()
      await expect(result).rejects.toThrow(/closed/i)
    }
    expect(() => repository.read(state.transactionKey)).toThrow(/closed/i)
  })

  it('does not publish a deferred CAS into the owner after its lifecycle signal aborts', async () => {
    let releasePersist!: () => void
    let markPersistStarted!: () => void
    const persistStarted = new Promise<void>((resolve) => { markPersistStarted = resolve })
    const persistGate = new Promise<void>((resolve) => { releasePersist = resolve })
    class DeferredRepository extends InMemoryBillRetryRepository {
      protected override async persist(
        states: Parameters<InMemoryBillRetryRepository['persist']>[0],
        staged: Parameters<InMemoryBillRetryRepository['persist']>[1],
        signal?: AbortSignal,
      ): Promise<void> {
        void states; void staged; void signal
        markPersistStarted()
        await persistGate
      }
    }
    const repository = new DeferredRepository()
    const state = createBillRetryState(bill(Date.now()), 'COMBINED')
    const controller = new AbortController()
    const mutation = repository.compareAndSet(state, undefined, controller.signal)
    await persistStarted
    controller.abort(new Error('runtime closed'))
    releasePersist()
    await expect(mutation).rejects.toThrow(/abort|closed|cancel/i)
    expect(repository.list()).toEqual([])
  })

  it('keeps a deferred confirmation CAS fenced after runtime shutdown times out', async () => {
    vi.useFakeTimers()
    try {
      let blockPersist = false
      let releasePersist!: () => void
      let markPersistStarted!: () => void
      const persistStarted = new Promise<void>((resolve) => { markPersistStarted = resolve })
      const persistGate = new Promise<void>((resolve) => { releasePersist = resolve })
      class DeferredRepository extends InMemoryBillRetryRepository {
        protected override async persist(
          states: Parameters<InMemoryBillRetryRepository['persist']>[0],
          staged: Parameters<InMemoryBillRetryRepository['persist']>[1],
          signal?: AbortSignal,
        ): Promise<void> {
          void states; void staged; void signal
          if (!blockPersist) return
          markPersistStarted()
          await persistGate
        }
      }
      class Transport extends EventEmitter {
        async start(): Promise<void> {}
        async stop(): Promise<void> {}
        async writeActive(): Promise<number> { return 0 }
        async writeResponse(): Promise<void> {}
      }
      const repository = new DeferredRepository()
      const pending = createBillRetryState(bill(Date.now()), 'COMBINED')
      await repository.compareAndSet(pending, undefined)
      const transport = new Transport()
      const lateEvents: unknown[] = []
      const runtime = new PileRuntime({
        pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
        transport, billRetryRepository: repository, shutdownTimeoutMs: 100,
        protocolEventSink: { append: (event) => { lateEvents.push(event) } },
      })
      await runtime.start()
      blockPersist = true
      transport.emit('frame', {
        sequence: 9, encryption: 0, type: 0x40,
        body: transactionConfirmationCodec.encode({ transactionId: pending.bill.record.transactionId, result: 0 }),
      })
      await persistStarted
      const stopping = runtime.stop().then(() => 'RESOLVED', () => 'REJECTED')
      await vi.advanceTimersByTimeAsync(100)
      expect(await stopping).toBe('REJECTED')
      const eventsAtClose = lateEvents.length

      releasePersist()
      await vi.advanceTimersByTimeAsync(0)
      expect(repository.read(pending.transactionKey)?.status).toBe('pending')
      expect(lateEvents).toHaveLength(eventsAtClose)
    } finally {
      vi.useRealTimers()
    }
  })

  it('closes a pile repository handle on stop and rejects restart with that closed handle', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-bill-owner-runtime-'))
    roots.push(root)
    const before = JsonBillRetryRepository.ownerCount
    const repository = new JsonBillRetryRepository(root)
    class Transport extends EventEmitter {
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(): Promise<number> { return 0 }
      async writeResponse(): Promise<void> {}
    }
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), billRetryRepository: repository,
    })
    await runtime.start()
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    await runtime.stop()
    expect(JsonBillRetryRepository.ownerCount).toBe(before)
    await expect(runtime.start()).rejects.toThrow(/closed/i)
  })

  it('restores a pending bill into a rebuilt runtime before rate verification', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-bill-runtime-'))
    roots.push(root)
    const createdAt = Date.now() - 10_000
    const first = new JsonBillRetryRepository(root)
    await first.initialize()
    const pending = createBillRetryState(bill(createdAt), 'COMBINED')
    expect(await first.compareAndSet(pending, undefined)).toBe(true)

    class Transport extends EventEmitter {
      readonly writes: number[] = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> { this.writes.push(type); return this.writes.length - 1 }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const second = new JsonBillRetryRepository(root)
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport, billRetryRepository: second,
    })
    await runtime.start()
    await expect.poll(() => transport.writes.slice(0, 2), { timeout: 5_000 }).toEqual([0x3b, 0x05])
    expect(second.read(pending.transactionKey)).toMatchObject({ automaticAttempts: 1, status: 'pending' })
    await runtime.stop()
    await first.close()
  })

  it('does not transmit 0x3b when durable bill creation fails', async () => {
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> { this.writes.push(type); return this.writes.length - 1 }
      async writeResponse(): Promise<void> {}
    }
    const repository: BillRetryRepository = {
      initialize: async () => undefined,
      list: () => [], read: () => undefined,
      compareAndSet: async () => { throw new Error('disk unavailable') },
    }
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport, billRetryRepository: repository,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    const now = Date.now()
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.from('20260716120000000000000000000002', 'hex'), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    transport.writes.length = 0
    await expect(gun.dispatch({ type: 'localStop', now: now + 2 })).rejects.toThrow('disk unavailable')
    expect(transport.writes).not.toContain(0x3b)
    expect(gun.gunState.phase).toBe('idle')
    await runtime.stop()
  })

  it('recovers a staged settlement from disk in a new runtime and sends one bill', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-settlement-outbox-'))
    roots.push(root)
    class FailFormalOnceRepository extends JsonBillRetryRepository {
      fail = true
      override compareAndSet(next: Parameters<JsonBillRetryRepository['compareAndSet']>[0], expected?: Parameters<JsonBillRetryRepository['compareAndSet']>[1]): Promise<boolean> {
        if (this.fail && expected === undefined) {
          this.fail = false
          return Promise.reject(new Error('formal CAS unavailable'))
        }
        return super.compareAndSet(next, expected)
      }
    }
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      constructor(private readonly onlineOnStart: boolean) { super() }
      async start(): Promise<void> { if (this.onlineOnStart) this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> { this.writes.push(type); return this.writes.length - 1 }
      async writeResponse(): Promise<void> {}
    }
    const now = Date.now()
    const firstRepository = new FailFormalOnceRepository(root)
    const first = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      now: () => now + 2, transport: new Transport(false), billRetryRepository: firstRepository,
    })
    await first.start()
    const gun = first.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.from('20260716120000000000000000000003', 'hex'), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    await expect(gun.dispatch({ type: 'localStop', now: now + 2 })).rejects.toThrow('formal CAS unavailable')
    expect(firstRepository.list()).toHaveLength(0)
    expect(firstRepository.listStagedSettlements()).toHaveLength(1)
    await first.stop()

    const transport = new Transport(true)
    const secondRepository = new JsonBillRetryRepository(root)
    const second = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      now: () => now + 3, transport, billRetryRepository: secondRepository,
    })
    await second.start()
    expect(transport.writes).toContain(0x05)
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(1)
    expect(secondRepository.list()).toHaveLength(1)
    expect(secondRepository.listStagedSettlements()).toHaveLength(0)
    await second.stop()
  })

  it('keeps one owner queue while last close overlaps a new same-path acquire', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-owner-closing-'))
    roots.push(root)
    let releaseSave!: () => void
    const saveGate = new Promise<void>((resolve) => { releaseSave = resolve })
    class SlowRepository extends JsonBillRetryRepository {
      protected override async persist(
        states: Parameters<JsonBillRetryRepository['persist']>[0],
        staged: Parameters<JsonBillRetryRepository['persist']>[1],
        signal?: AbortSignal,
      ): Promise<void> {
        await saveGate
        await super.persist(states, staged, signal)
      }
    }
    const before = JsonBillRetryRepository.ownerCount
    const slow = new SlowRepository(root)
    await slow.initialize()
    const state = createBillRetryState(bill(Date.now()), 'COMBINED')
    const saving = slow.compareAndSet(state, undefined)
    const closing = slow.close()
    await expect(slow.compareAndSet(state, undefined)).rejects.toThrow(/closed/i)
    expect(() => slow.list()).toThrow(/closed/i)
    const replacement = new JsonBillRetryRepository(root)
    const initializing = replacement.initialize()
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    releaseSave()
    await expect(saving).rejects.toThrow(/closed|abort/i)
    await closing
    await initializing
    expect(replacement.read(state.transactionKey)).toBeUndefined()
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    await replacement.close()
    expect(JsonBillRetryRepository.ownerCount).toBe(before)
  })

  it('keeps a shared physical load independent from an aborted initialize caller', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-owner-loading-close-'))
    roots.push(root)
    let releaseLoad!: () => void
    const loadGate = new Promise<void>((resolve) => { releaseLoad = resolve })
    let markLoadStarted!: () => void
    const loadStarted = new Promise<void>((resolve) => { markLoadStarted = resolve })
    const originalLoad = JsonRepository.prototype.load
    const load = vi.spyOn(JsonRepository.prototype, 'load').mockImplementation(async function (
      this: JsonRepository<z.ZodType>,
    ) {
      await Promise.resolve()
      markLoadStarted()
      await loadGate
      return originalLoad.call(this)
    })
    try {
      const before = JsonBillRetryRepository.ownerCount
      const first = new JsonBillRetryRepository(root)
      const firstController = new AbortController()
      const firstInitializing = first.initialize(firstController.signal)
      await loadStarted

      const replacement = new JsonBillRetryRepository(root)
      const replacementInitializing = replacement.initialize()
      firstController.abort(new Error('first runtime stopped'))
      const closing = first.close()
      let closeSettled = false
      void closing.finally(() => { closeSettled = true })
      await Promise.resolve()
      expect(closeSettled).toBe(false)
      expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)

      releaseLoad()
      await expect(firstInitializing).rejects.toThrow(/stopped|abort|closed/i)
      await Promise.all([closing, replacementInitializing])
      expect(load).toHaveBeenCalledTimes(1)
      expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)

      const state = createBillRetryState(bill(Date.now()), 'COMBINED')
      await expect(replacement.compareAndSet(state, undefined)).resolves.toBe(true)
      expect(replacement.read(state.transactionKey)).toEqual(state)
      await replacement.close()
      expect(JsonBillRetryRepository.ownerCount).toBe(before)
    } finally {
      load.mockRestore()
      releaseLoad()
    }
  })

  it('does not restore a bill timer when stop overlaps a retry send and ignores its stale callback after restart', async () => {
    let now = Date.now()
    type Handle = { callback: () => void; active: boolean }
    const handles: Handle[] = []
    const scheduler = {
      set: (callback: () => void): Handle => {
        const handle: Handle = {
          callback: () => { handle.active = false; callback() },
          active: true,
        }
        handles.push(handle)
        return handle
      },
      clear: (handle: unknown): void => { (handle as Handle).active = false },
    }
    let releaseRetryWrite!: () => void
    const retryWriteGate = new Promise<void>((resolve) => { releaseRetryWrite = resolve })
    let markRetryWriteStarted!: () => void
    const retryWriteStarted = new Promise<void>((resolve) => { markRetryWriteStarted = resolve })
    class Transport extends EventEmitter {
      writes = 0
      stopped = false
      async start(): Promise<void> { this.stopped = false }
      async stop(): Promise<void> { this.stopped = true }
      async writeActive(type: number): Promise<number> {
        if (type === 0x3b) {
          this.writes += 1
          if (this.writes === 2) { markRetryWriteStarted(); await retryWriteGate }
        }
        return this.writes
      }
      async writeResponse(): Promise<void> {}
    }
    class Repository extends InMemoryBillRetryRepository {
      casCalls = 0
      override compareAndSet(next: Parameters<InMemoryBillRetryRepository['compareAndSet']>[0], expected?: Parameters<InMemoryBillRetryRepository['compareAndSet']>[1]): Promise<boolean> {
        this.casCalls += 1
        return super.compareAndSet(next, expected)
      }
    }
    const repository = new Repository()
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      now: () => now, scheduler, transport, billRetryRepository: repository,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    const transactionId = Buffer.from('20260716120000000000000000000004', 'hex')
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId, pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    await gun.dispatch({ type: 'localStop', now: now + 2 })
    expect(runtime.billTimerCount).toBe(1)

    const retry = handles.at(-1)!
    now += 30_010
    retry.callback()
    await retryWriteStarted
    const stopping = runtime.stop()
    await expect.poll(() => transport.stopped).toBe(true)
    releaseRetryWrite()
    await stopping
    expect(runtime.billTimerCount).toBe(0)
    expect(handles.filter(({ active }) => active)).toHaveLength(0)

    await runtime.start()
    const writesBeforeStale = transport.writes
    const casBeforeStale = repository.casCalls
    retry.callback()
    await Promise.resolve()
    expect(transport.writes).toBe(writesBeforeStale)
    expect(repository.casCalls).toBe(casBeforeStale)
    expect(runtime.billTimerCount).toBe(0)
    await runtime.stop()
  })

  it('shares staged persistence across overlapping recoveries and lets the current one send once', async () => {
    let releaseCas!: () => void
    const casGate = new Promise<void>((resolve) => { releaseCas = resolve })
    class Repository extends InMemoryBillRetryRepository {
      casCalls = 0
      override async compareAndSet(
        next: Parameters<InMemoryBillRetryRepository['compareAndSet']>[0],
        expected?: Parameters<InMemoryBillRetryRepository['compareAndSet']>[1],
        signal?: AbortSignal,
      ): Promise<boolean> {
        if (expected === undefined) {
          this.casCalls += 1
          await casGate
        }
        return super.compareAndSet(next, expected, signal)
      }
    }
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      recovery?: (signal: AbortSignal) => Promise<void>
      setPostLoginRecovery(value: (signal: AbortSignal) => Promise<void>): void { this.recovery = value }
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> { this.writes.push(type); return this.writes.length - 1 }
      async writeResponse(): Promise<void> {}
    }
    const repository = new Repository()
    const staged = createBillRetryState(bill(Date.now() - 10_000), 'COMBINED')
    await repository.stageSettlement(staged)
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport, billRetryRepository: repository,
    })
    await runtime.start()
    const a = new AbortController()
    const b = new AbortController()
    const first = transport.recovery!(a.signal)
    await expect.poll(() => repository.casCalls).toBe(1)
    a.abort()
    const second = transport.recovery!(b.signal)
    releaseCas()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await second
    expect(repository.casCalls).toBe(2)
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(1)
    await runtime.stop()
  })

  it('keeps an early 0x40 confirmation terminal when the delayed 0x3b write completes', async () => {
    let releaseWrite!: () => void
    const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
    let markWriteStarted!: () => void
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve })
    class Transport extends EventEmitter {
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> {
        if (type === 0x3b) { markWriteStarted(); await writeGate }
        return 0
      }
      async writeResponse(): Promise<void> {}
    }
    const repository = new InMemoryBillRetryRepository()
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport, billRetryRepository: repository,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    const now = Date.now()
    const transactionId = Buffer.from('20260716120000000000000000000003', 'hex')
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId, pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    const stopping = gun.dispatch({ type: 'localStop', now: now + 2 })
    await writeStarted
    transport.emit('frame', {
      sequence: 9, encryption: 0, type: 0x40,
      body: transactionConfirmationCodec.encode({ transactionId, result: 0 }),
    })
    await expect.poll(() => repository.read(transactionId.toString('hex'))?.status).toBe('confirmed')
    releaseWrite()
    await stopping
    await expect.poll(() => repository.read(transactionId.toString('hex'))?.automaticAttempts).toBe(1)
    expect(repository.read(transactionId.toString('hex'))?.status).toBe('confirmed')
    await runtime.stop()
  })
})
