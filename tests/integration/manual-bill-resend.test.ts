import { EventEmitter } from 'node:events'

import { describe, expect, it } from 'vitest'
import type { BillingModel } from '../../src/core/billing/model'
import { advanceBillRetry, createBillRetryState, type BillRetryState } from '../../src/core/domain/bill-retry'
import type { BillRecord } from '../../src/core/domain/gun-machine'
import { createGunCode, createModelCode, createPileCode, MessageType } from '../../src/core/protocol/messages'
import { InMemoryBillRetryRepository } from '../../src/main/persistence/bill-retry-repository'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'

const pileCode = createPileCode('10000000000001')
const gunCode = createGunCode('01')
const BASE = new Date(2026, 6, 18, 10, 0, 0).getTime()
const model: BillingModel = { modelCode: createModelCode('0001'), sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never, peakElectricityRate: 1n as never, peakServiceRate: 1n as never, flatElectricityRate: 1n as never, flatServiceRate: 1n as never, valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never, lossPercent: 0 as never, periods: Array(48).fill(0) as never }
function bill(createdAt: number, byte: number): BillRecord {
  const band = { priceHundredThousandths: 1n, energyTenThousandths: 0n, lossEnergyTenThousandths: 0n, amountTenThousandths: 0n }
  return { createdAt, clockOffsetMs: 0, model, record: { transactionId: Buffer.alloc(16, byte), pileCode, gunCode, startTime: new Date(createdAt - 1), endTime: new Date(createdAt), sharp: band, peak: band, flat: band, valley: band, meterStartTenThousandths: 0n, meterEndTenThousandths: 0n, totalEnergyTenThousandths: 0n, totalLossEnergyTenThousandths: 0n, totalAmountTenThousandths: 0n, vin: '', transactionType: 1, transactionTime: new Date(createdAt), stopReason: 0x45, physicalCard: Buffer.alloc(8) } }
}
class Transport extends EventEmitter {
  writes: number[] = []
  failBills = false
  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(type: number): Promise<number> {
    this.writes.push(type)
    if (this.failBills && type === MessageType.TRANSACTION_RECORD) throw new Error('manual write failed')
    return this.writes.length
  }
  async writeResponse(): Promise<void> {}
}

function exhausted(state: BillRetryState): BillRetryState {
  let current = state
  while (current.status === 'pending') {
    current = advanceBillRetry(current, {
      type: 'writeSucceeded', now: current.nextRetryAt!, mode: 'automatic',
    }).state
  }
  return current
}

describe('manual bill resend runtime port', () => {
  it('resends only persisted pending or exhausted bills without changing automatic counters/schedule', async () => {
    const repository = new InMemoryBillRetryRepository()
    await repository.initialize()
    const base = createBillRetryState(bill(BASE, 1), 'FIVE_MINUTE_ONE_RETRY')
    await repository.compareAndSet(base)
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, billRetryRepository: repository, now: () => BASE + 1_000 })
    await runtime.start()
    const before = repository.read(base.transactionKey)!
    const timersBefore = runtime.billTimerCount
    await expect(runtime.manualResendBill(base.transactionKey)).resolves.toBe(true)
    const after = repository.read(base.transactionKey)!
    expect(transport.writes.at(-1)).toBe(MessageType.TRANSACTION_RECORD)
    expect(after).toMatchObject({ automaticAttempts: before.automaticAttempts, nextRetryAt: before.nextRetryAt, manualAttempts: before.manualAttempts + 1 })
    expect(runtime.billTimerCount).toBe(timersBefore)
    await runtime.stop()
  })

  it('rejects confirmed and unknown bills', async () => {
    const repository = new InMemoryBillRetryRepository()
    await repository.initialize()
    const pending = createBillRetryState(bill(BASE, 2), 'COMBINED')
    const confirmed = advanceBillRetry(pending, { type: 'confirmation', now: BASE + 1_000, result: 0 }).state
    await repository.compareAndSet(confirmed)
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport: new Transport(), billRetryRepository: repository, now: () => BASE + 2_000 })
    await runtime.start()
    await expect(runtime.manualResendBill(confirmed.transactionKey)).resolves.toBe(false)
    await expect(runtime.manualResendBill('00'.repeat(16))).resolves.toBe(false)
    expect(repository.read(confirmed.transactionKey)).toEqual(confirmed)
    await runtime.stop()
  })

  it('successfully resends persisted rejected and exhausted bills', async () => {
    const repository = new InMemoryBillRetryRepository()
    await repository.initialize()
    const rejected = advanceBillRetry(createBillRetryState(bill(BASE, 3), 'COMBINED'), {
      type: 'confirmation', now: BASE + 1, result: 1,
    }).state
    const exhaustedState = exhausted(createBillRetryState(bill(BASE, 4), 'FIVE_MINUTE_ONE_RETRY'))
    await repository.compareAndSet(rejected)
    await repository.compareAndSet(exhaustedState)
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, billRetryRepository: repository, now: () => BASE + 1_000_000 })
    await runtime.start()

    for (const state of [rejected, exhaustedState]) {
      const before = repository.read(state.transactionKey)!
      const timersBefore = runtime.billTimerCount
      await expect(runtime.manualResendBill(state.transactionKey)).resolves.toBe(true)
      expect(repository.read(state.transactionKey)).toMatchObject({
        status: before.status, automaticAttempts: before.automaticAttempts,
        nextRetryAt: before.nextRetryAt, manualAttempts: before.manualAttempts + 1,
      })
      expect(runtime.billTimerCount).toBe(timersBefore)
    }
    expect(transport.writes.filter((type) => type === MessageType.TRANSACTION_RECORD)).toHaveLength(2)
    await runtime.stop()
  })

  it('preserves automatic retry state and timer when the manual write fails', async () => {
    const repository = new InMemoryBillRetryRepository()
    await repository.initialize()
    const pending = createBillRetryState(bill(BASE, 5), 'COMBINED')
    await repository.compareAndSet(pending)
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, billRetryRepository: repository, now: () => BASE + 1_000 })
    await runtime.start()
    const before = repository.read(pending.transactionKey)!
    const timersBefore = runtime.billTimerCount
    transport.failBills = true

    await expect(runtime.manualResendBill(pending.transactionKey)).rejects.toThrow('manual write failed')
    expect(repository.read(pending.transactionKey)).toMatchObject({
      automaticAttempts: before.automaticAttempts, manualAttempts: before.manualAttempts,
      nextRetryAt: before.nextRetryAt,
    })
    expect(runtime.billTimerCount).toBe(timersBefore)
    await runtime.stop()
  })

  it('does not send or disturb automatic retry state after repeated manual CAS conflicts', async () => {
    class ConflictingRepository extends InMemoryBillRetryRepository {
      conflict = false
      override compareAndSet(next: BillRetryState, expected?: BillRetryState, signal?: AbortSignal): Promise<boolean> {
        return this.conflict ? Promise.resolve(false) : super.compareAndSet(next, expected, signal)
      }
    }
    const repository = new ConflictingRepository()
    await repository.initialize()
    const pending = createBillRetryState(bill(BASE, 6), 'COMBINED')
    await repository.compareAndSet(pending)
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, billRetryRepository: repository, now: () => BASE + 1_000 })
    await runtime.start()
    const before = repository.read(pending.transactionKey)!
    const timersBefore = runtime.billTimerCount
    const writesBefore = transport.writes.length
    repository.conflict = true

    await expect(runtime.manualResendBill(pending.transactionKey)).rejects.toThrow(/CAS conflict limit/)
    expect(repository.read(pending.transactionKey)).toEqual(before)
    expect(runtime.billTimerCount).toBe(timersBefore)
    expect(transport.writes).toHaveLength(writesBefore)
    repository.conflict = false
    await runtime.stop()
  })
})
