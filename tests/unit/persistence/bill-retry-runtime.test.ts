import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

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
  it('shares one same-process owner for repositories targeting the same file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-bill-owner-'))
    roots.push(root)
    const left = new JsonBillRetryRepository(root)
    const right = new JsonBillRetryRepository(root)
    expect(right.initialize()).toBe(left.initialize())
    await left.initialize()
    const state = createBillRetryState(bill(Date.now()), 'COMBINED')
    const [createdLeft, createdRight] = await Promise.all([
      left.compareAndSet(state, undefined),
      right.compareAndSet(state, undefined),
    ])
    expect([createdLeft, createdRight].sort()).toEqual([false, true])
    expect(right.read(state.transactionKey)).toEqual(left.read(state.transactionKey))
    left.release()
    right.release()
  })

  it('reference-counts shared JSON owners and releases the final path owner', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-bill-owner-release-'))
    roots.push(root)
    const before = JsonBillRetryRepository.ownerCount
    const left = new JsonBillRetryRepository(root)
    const right = new JsonBillRetryRepository(root)
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    left.release()
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    await right.initialize()
    right.release()
    expect(JsonBillRetryRepository.ownerCount).toBe(before)
    await left.initialize()
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    left.release()
  })

  it('acquires and releases a JSON owner across pile runtime restarts', async () => {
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
    await runtime.start()
    expect(JsonBillRetryRepository.ownerCount).toBe(before + 1)
    await runtime.stop()
    expect(JsonBillRetryRepository.ownerCount).toBe(before)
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
    first.release()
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
