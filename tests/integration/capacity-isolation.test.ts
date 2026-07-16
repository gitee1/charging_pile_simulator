import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { BillingEngine, type BillingSnapshot } from '../../src/core/billing/engine'
import { ProtocolClock } from '../../src/core/billing/clock'
import type { GunState } from '../../src/core/domain/gun-machine'
import {
  createGunCode,
  createPileCode,
  MessageType,
  type GunCode,
} from '../../src/core/protocol/messages'
import type { PileTransport } from '../../src/main/runtime/pile-runtime'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'

afterEach(() => {
  vi.useRealTimers()
})

const model = {
  modelCode: '0001' as never,
  sharpElectricityRate: 100_000n as never,
  sharpServiceRate: 10_000n as never,
  peakElectricityRate: 100_000n as never,
  peakServiceRate: 10_000n as never,
  flatElectricityRate: 100_000n as never,
  flatServiceRate: 10_000n as never,
  valleyElectricityRate: 100_000n as never,
  valleyServiceRate: 10_000n as never,
  lossPercent: 5 as never,
  periods: Array(48).fill(0) as never,
}

class Transport extends EventEmitter implements PileTransport {
  readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []

  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(type: number, body: Buffer): Promise<number> {
    const sequence = this.writes.length
    this.writes.push({ sequence, type, body })
    return sequence
  }
  async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
    this.writes.push({ sequence, type, body })
  }
}

function meteredSnapshot(state: GunState, now: number): BillingSnapshot {
  const attempt = state.startAttempt
  if (!attempt) throw new Error('missing active attempt')
  const clock = new ProtocolClock(() => attempt.createdAt)
  clock.enableTestOffset(attempt.clockOffsetMs)
  const engine = new BillingEngine({
    attempt: clock.createStartAttempt(attempt.model),
    startSystemTimeMs: attempt.createdAt,
    meterStart4: attempt.snapshot.meterStart4,
    batteryCapacityWh: 100_000n,
    initialSocPercent: state.initialSocPercent,
  })
  engine.advance({ systemTimeMs: now, powerWatts: 10_000n, speed: 1 })
  return engine.snapshot()
}

describe('gun isolation', () => {
  it('runs two complete orders on a four-gun pile without sharing transaction, timer, stop, or bill state', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const pileCode = createPileCode('10000000000001')
    const gunCodes = Array.from({ length: 4 }, (_, index) =>
      createGunCode(String(index + 1).padStart(2, '0')))
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'DC',
      gunCodes,
      transport,
      billingModel: model,
    })
    await runtime.start()
    const first = runtime.guns.get(gunCodes[0] as GunCode)!
    const second = runtime.guns.get(gunCodes[1] as GunCode)!
    const transactionA = Buffer.from('11111111111111111111111111111111', 'hex')
    const transactionB = Buffer.from('22222222222222222222222222222222', 'hex')
    const base = Date.now()

    for (const [gun, transactionId] of [[first, transactionA], [second, transactionB]] as const) {
      await gun.dispatch({ type: 'takeGun', now: base })
      await gun.dispatch({ type: 'plugIn', now: base + 1 })
      await gun.dispatch({
        type: 'remoteStart',
        now: base + 2,
        request: {
          transactionId,
          pileCode,
          gunCode: gun.gunState.gunCode,
          logicalCard: '0000000000000001' as never,
          physicalCard: Buffer.alloc(8),
          balance: 1_000_000n,
        },
      })
      await gun.dispatch({ type: 'enterCharging', now: base + 3 })
    }

    const firstSnapshot = meteredSnapshot(first.gunState, base + 10_000)
    const secondSnapshot = meteredSnapshot(second.gunState, base + 12_000)
    await first.dispatch({ type: 'localStop', now: base + 10_000, snapshot: firstSnapshot })
    await second.dispatch({
      type: 'setFault',
      now: base + 12_000,
      fault: 'module-fault',
      snapshot: secondSnapshot,
    })

    expect(first.gunState).toMatchObject({ phase: 'idle', lastStopReason: 0x45 })
    expect(second.gunState).toMatchObject({ phase: 'idle', fault: 'module-fault', lastStopReason: 0x71 })
    expect(first.gunState.timers).toEqual({})
    expect(second.gunState.timers).toEqual({})
    expect([...runtime.billRetries.keys()].sort()).toEqual([
      transactionA.toString('hex'),
      transactionB.toString('hex'),
    ].sort())
    expect(runtime.billRetries.get(transactionA.toString('hex'))?.bill.record).toMatchObject({
      transactionId: transactionA,
      gunCode: gunCodes[0],
      stopReason: 0x45,
    })
    expect(runtime.billRetries.get(transactionB.toString('hex'))?.bill.record).toMatchObject({
      transactionId: transactionB,
      gunCode: gunCodes[1],
      stopReason: 0x71,
    })
    expect(runtime.guns.get(gunCodes[2] as GunCode)?.gunState.phase).toBe('idle')
    expect(runtime.guns.get(gunCodes[2] as GunCode)?.gunState.fault).toBeUndefined()
    expect(runtime.guns.get(gunCodes[3] as GunCode)?.gunState.phase).toBe('idle')
    expect(runtime.guns.get(gunCodes[3] as GunCode)?.gunState.fault).toBeUndefined()
    expect(transport.writes.filter(({ type }) => type === MessageType.TRANSACTION_RECORD)).toHaveLength(2)

    await runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts from one to eight guns and rejects any pile outside that range', () => {
    const pileCode = createPileCode('10000000000001')
    const transport = new Transport()
    expect(() => new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [], transport, billingModel: model,
    })).toThrow(/one to eight guns/i)
    expect(() => new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: Array.from({ length: 9 }, (_, index) => createGunCode(String(index + 1).padStart(2, '0'))),
      transport,
      billingModel: model,
    })).toThrow(/one to eight guns/i)
  })
})
