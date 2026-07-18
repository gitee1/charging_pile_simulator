import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { BillingEngine, type BillingSnapshot } from '../../src/core/billing/engine'
import { ProtocolClock } from '../../src/core/billing/clock'
import type { GunState } from '../../src/core/domain/gun-machine'
import {
  billingModelVerifyResponseCodec,
  createGunCode,
  createPileCode,
  MessageType,
  realtimeDataCodec,
  remoteStartRequestCodec,
  remoteStartResponseCodec,
  remoteStopRequestCodec,
  remoteStopResponseCodec,
  transactionConfirmationCodec,
  transactionRecordCodec,
  type GunCode,
} from '../../src/core/protocol/messages'
import { TcpClient } from '../../src/main/network/tcp-client'
import type { PileTransport } from '../../src/main/runtime/pile-runtime'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'
import { FakePlatform } from './fake-platform'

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
  it('keeps the current bill retry timer owned when a cleared reconnect callback arrives late', async () => {
    class RetryScheduler {
      now = Date.parse('2038-01-02T03:04:05.000Z')
      private next = 1
      readonly active = new Map<number, { callback: () => void; delay: number }>()
      readonly cleared: Array<{ callback: () => void; delay: number }> = []
      readonly api = {
        set: (callback: () => void, delay: number): unknown => {
          const handle = this.next++
          this.active.set(handle, { callback, delay })
          return handle
        },
        clear: (handle: unknown): void => {
          const task = this.active.get(handle as number)
          if (task) this.cleared.push(task)
          this.active.delete(handle as number)
        },
      }
      async fireClearedRetry(): Promise<void> {
        this.cleared.filter(({ delay }) => delay === 30_000).at(-1)?.callback()
        await Promise.resolve()
        await Promise.resolve()
      }
      retryCount(): number {
        return [...this.active.values()].filter(({ delay }) => delay === 30_000).length
      }
      latest(delay: number): { handle: number; callback: () => void } {
        const entry = [...this.active.entries()].filter(([, task]) => task.delay === delay).at(-1)
        if (!entry) throw new Error(`No active task for delay ${delay}`)
        return { handle: entry[0], callback: entry[1].callback }
      }
      async fire(handle: number, callback: () => void): Promise<void> {
        this.active.delete(handle)
        callback()
        await Promise.resolve()
        await Promise.resolve()
      }
    }
    class RetryTransport extends EventEmitter implements PileTransport {
      readonly writes: number[] = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> {
        this.writes.push(type)
        return this.writes.length - 1
      }
      async writeResponse(_sequence: number, type: number): Promise<void> { this.writes.push(type) }
    }
    const scheduler = new RetryScheduler()
    const transport = new RetryTransport()
    const pileCode = createPileCode('10000000000008')
    const gunCode = createGunCode('01')
    const transactionId = Buffer.from('88888888888888888888888888888888', 'hex')
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model,
      now: () => scheduler.now, scheduler: scheduler.api,
    })
    await runtime.start()
    transport.emit('frame', {
      sequence: 1, encryption: 0, type: 0x06,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)
    transport.emit('frame', {
      sequence: 2, encryption: 0, type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId, pileCode, gunCode, logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8), balance: 1_000n,
      }),
    })
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('starting'))
    await runtime.enterCharging(gunCode)
    scheduler.now += 1_000
    transport.emit('frame', {
      sequence: 3, encryption: 0, type: 0x36,
      body: remoteStopRequestCodec.encode({ pileCode, gunCode }),
    })
    await vi.waitFor(() => expect(runtime.billRetries.get(transactionId.toString('hex'))?.automaticAttempts).toBe(1))
    expect(scheduler.retryCount()).toBe(1)

    const oldRetry = scheduler.latest(30_000)
    transport.emit('recovering', new Error('offline'))
    expect(scheduler.retryCount()).toBe(0)
    const sends = transport.writes.filter((type) => type === 0x3b).length
    scheduler.now += 30_000
    oldRetry.callback()
    await Promise.resolve()
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(sends)
    transport.emit('online')
    await vi.waitFor(() => expect(runtime.billRetries.get(transactionId.toString('hex'))?.automaticAttempts).toBe(2))
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(sends + 1)
    expect(scheduler.retryCount()).toBe(1)
    expect(scheduler.retryCount()).toBe(1)
    transport.emit('frame', {
      sequence: 4, encryption: 0, type: 0x40,
      body: transactionConfirmationCodec.encode({ transactionId, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billRetries.get(transactionId.toString('hex'))?.status).toBe('confirmed'))
    expect(runtime.billTimerCount).toBe(0)
    const sendsAfterConfirmation = transport.writes.filter((type) => type === 0x3b).length
    await scheduler.fireClearedRetry()
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(sendsAfterConfirmation)
    await runtime.stop()
    expect(scheduler.retryCount()).toBe(0)

    const exhaustedScheduler = new RetryScheduler()
    const exhaustedTransport = new RetryTransport()
    const exhaustedPile = createPileCode('10000000000007')
    const exhaustedTransaction = Buffer.from('77777777777777777777777777777777', 'hex')
    const exhaustedRuntime = new PileRuntime({
      pileCode: exhaustedPile, pileType: 'AC', gunCodes: [gunCode], transport: exhaustedTransport,
      billingModel: model, billRetryStrategy: 'FIVE_MINUTE_ONE_RETRY',
      now: () => exhaustedScheduler.now, scheduler: exhaustedScheduler.api,
    })
    await exhaustedRuntime.start()
    exhaustedTransport.emit('frame', {
      sequence: 5, encryption: 0, type: 0x06,
      body: billingModelVerifyResponseCodec.encode({
        pileCode: exhaustedPile, modelCode: model.modelCode, result: 0,
      }),
    })
    await vi.waitFor(() => expect(exhaustedRuntime.billingModelValid).toBe(true))
    await exhaustedRuntime.plugIn(gunCode)
    exhaustedTransport.emit('frame', {
      sequence: 6, encryption: 0, type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId: exhaustedTransaction, pileCode: exhaustedPile, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
      }),
    })
    await vi.waitFor(() => expect(exhaustedRuntime.guns.get(gunCode)?.gunState.phase).toBe('starting'))
    await exhaustedRuntime.enterCharging(gunCode)
    exhaustedScheduler.now += 1_000
    exhaustedTransport.emit('frame', {
      sequence: 7, encryption: 0, type: 0x36,
      body: remoteStopRequestCodec.encode({ pileCode: exhaustedPile, gunCode }),
    })
    await vi.waitFor(() => expect(exhaustedRuntime.billRetries.get(exhaustedTransaction.toString('hex'))?.automaticAttempts).toBe(1))
    expect(exhaustedRuntime.billTimerCount).toBe(1)
    const exhaustedCallback = exhaustedScheduler.latest(300_000)
    exhaustedScheduler.now += 300_000
    await exhaustedScheduler.fire(exhaustedCallback.handle, exhaustedCallback.callback)
    await vi.waitFor(() => expect(exhaustedRuntime.billRetries.get(exhaustedTransaction.toString('hex'))?.status).toBe('exhausted'))
    expect(exhaustedRuntime.billTimerCount).toBe(0)
    const exhaustedSends = exhaustedTransport.writes.filter((type) => type === 0x3b).length
    exhaustedCallback.callback()
    await Promise.resolve()
    expect(exhaustedTransport.writes.filter((type) => type === 0x3b)).toHaveLength(exhaustedSends)
    await exhaustedRuntime.stop()
  })

  it.each([
    ['AC', 0x35],
    ['DC', 0x21],
    ['DC', 0x19],
    ['AC', 0x13],
  ] as const)('keeps a %s bill durable when the stop flow starts failing at 0x%s', async (pileType, failureType) => {
    class FailingTransport extends EventEmitter implements PileTransport {
      readonly writes: number[] = []
      failing = false
      armed = false
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> {
        this.writes.push(type)
        if (this.armed && type === failureType) this.failing = true
        if (this.failing) throw new Error(`offline at 0x${type.toString(16)}`)
        return this.writes.length - 1
      }
      async writeResponse(_sequence: number, type: number): Promise<void> {
        this.writes.push(type)
        if (this.armed && type === failureType) this.failing = true
        if (this.failing) throw new Error(`offline at 0x${type.toString(16)}`)
      }
    }
    const pileCode = createPileCode('10000000000009')
    const gunCode = createGunCode('01')
    const transactionId = Buffer.from('99999999999999999999999999999999', 'hex')
    const transport = new FailingTransport()
    const runtime = new PileRuntime({ pileCode, pileType, gunCodes: [gunCode], transport, billingModel: model })
    await runtime.start()
    transport.emit('frame', {
      sequence: 1, encryption: 0, type: 0x06,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)
    transport.emit('frame', {
      sequence: 2, encryption: 0, type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId, pileCode, gunCode, logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      }),
    })
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('starting'))
    expect(await runtime.enterCharging(gunCode)).toBe(true)
    transport.armed = true
    transport.emit('frame', {
      sequence: 3, encryption: 0, type: 0x36,
      body: remoteStopRequestCodec.encode({ pileCode, gunCode }),
    })

    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('idle'))
    await vi.waitFor(() => expect(runtime.billRetries.get(transactionId.toString('hex'))).toBeDefined())
    const retry = runtime.billRetries.get(transactionId.toString('hex'))
    expect(retry).toBeDefined()
    expect(retry?.automaticAttempts).toBe(0)
    await vi.waitFor(() => expect(runtime.protocolEvents.some(({ direction, detail }) =>
      direction === 'error' && detail?.includes('offline at'))).toBe(true))
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(1)
    expect(runtime.billTimerCount).toBe(0)
    await new Promise((resolve) => setImmediate(resolve))
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(1)

    transport.failing = false
    transport.armed = false
    transport.emit('recovering', new Error('test reconnect'))
    transport.emit('online')
    await vi.waitFor(() => expect(runtime.billRetries.get(transactionId.toString('hex'))?.automaticAttempts).toBe(1))
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(2)
    await runtime.stop()
  })

  it('settles a live remote TCP stop with one nonzero billing snapshot shared by 0x13 and 0x3B', async () => {
    const platform = new FakePlatform()
    let now = Date.parse('2026-01-01T00:00:00.000Z')
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const transactionId = Buffer.from('11111111111111111111111111111111', 'hex')
    const port = await platform.listen()
    const transport = new TcpClient({
      host: '127.0.0.1', port, pileCode, pileType: 'AC', gunCodes: [gunCode],
      heartbeatIntervalMs: 60_000, loginTimeoutMs: 200, reconnectDelaysMs: [],
    })
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model,
      now: () => now, chargingPowerWatts: 10_000n,
    })
    try {
      await runtime.start()
      await platform.waitForType(0x05)
      const socket = platform.socketForPile(pileCode)
      platform.send(socket, 20, 0x06, billingModelVerifyResponseCodec.encode({
        pileCode, modelCode: model.modelCode, result: 0,
      }))
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
      await runtime.plugIn(gunCode)
      platform.send(socket, 21, 0x34, remoteStartRequestCodec.encode({
        transactionId, pileCode, gunCode, logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      }))
      await platform.waitForType(0x33)
      await runtime.enterCharging(gunCode)
      now += 360_000
      platform.send(socket, 22, 0x36, remoteStopRequestCodec.encode({ pileCode, gunCode }))
      const stopFrame = await platform.waitForType(0x35)
      const realtimeFrame = await platform.waitForType(0x13, ({ body }) => realtimeDataCodec.decode(body).status === 2)
      const billFrame = await platform.waitForType(0x3b)

      expect(stopFrame.sequence).toBe(22)
      expect(remoteStopResponseCodec.decode(stopFrame.body)).toMatchObject({ result: 1, failureReason: 0 })
      const realtime = realtimeDataCodec.decode(realtimeFrame.body)
      const bill = transactionRecordCodec.decode(billFrame.body)
      expect(realtime.energyTenThousandths).toBeGreaterThan(0n)
      expect(bill.totalEnergyTenThousandths).toBeGreaterThan(0n)
      expect(realtime.energyTenThousandths).toBe(bill.totalEnergyTenThousandths)
      expect(realtime.lossEnergyTenThousandths).toBe(bill.totalLossEnergyTenThousandths)
      expect(realtime.amountTenThousandths).toBe(bill.totalAmountTenThousandths)
      expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('idle')
      expect(runtime.protocolEvents.filter(({ type }) => type !== undefined).map(({ type }) => type)).toEqual(
        expect.arrayContaining([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x34, 0x33, 0x36, 0x35, 0x13, 0x3b]),
      )
      expect(runtime.protocolEvents).toContainEqual(expect.objectContaining({
        direction: 'out', type: 0x13, pileCode, gunCode, crc: 'valid', rawHex: expect.any(String),
      }))
    } finally {
      await runtime.stop()
      await platform.close()
    }
  })

  it('runs two independent remote TCP orders on a four-gun DC pile while two guns remain idle', async () => {
    const platform = new FakePlatform()
    let now = Date.parse('2026-01-01T01:00:00.000Z')
    const pileCode = createPileCode('10000000000002')
    const gunCodes = Array.from({ length: 4 }, (_, index) => createGunCode(String(index + 1).padStart(2, '0')))
    const transactionIds = [
      Buffer.from('11111111111111111111111111111111', 'hex'),
      Buffer.from('22222222222222222222222222222222', 'hex'),
    ]
    const port = await platform.listen()
    const transport = new TcpClient({
      host: '127.0.0.1', port, pileCode, pileType: 'DC', gunCodes,
      heartbeatIntervalMs: 60_000, loginTimeoutMs: 200, reconnectDelaysMs: [],
    })
    const runtime = new PileRuntime({
      pileCode, pileType: 'DC', gunCodes, transport, billingModel: model,
      now: () => now, chargingPowerWatts: 20_000n,
    })
    try {
      await runtime.start()
      await platform.waitForType(0x05)
      const socket = platform.socketForPile(pileCode)
      platform.send(socket, 30, 0x06, billingModelVerifyResponseCodec.encode({
        pileCode, modelCode: model.modelCode, result: 0,
      }))
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))

      for (let index = 0; index < 2; index += 1) {
        const gunCode = gunCodes[index]!
        const transactionId = transactionIds[index]!
        await runtime.takeGun(gunCode)
        await runtime.plugIn(gunCode)
        platform.send(socket, 40 + index, 0x34, remoteStartRequestCodec.encode({
          transactionId, pileCode, gunCode, logicalCard: `000000000000000${index + 1}` as never,
          physicalCard: Buffer.alloc(8, index), balance: 1_000_000n,
        }))
        const response = await platform.waitForType(0x33, ({ body }) => body.subarray(0, 16).equals(transactionId))
        expect(remoteStartResponseCodec.decode(response.body)).toMatchObject({ result: 1, failureReason: 0 })
        await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('starting'))
        expect(await runtime.enterCharging(gunCode)).toBe(true)
      }
      expect(gunCodes.map((gunCode) => runtime.guns.get(gunCode)?.gunState.phase)).toEqual([
        'charging', 'charging', 'idle', 'idle',
      ])

      now += 180_000
      for (let index = 0; index < 2; index += 1) {
        const gunCode = gunCodes[index]!
        platform.send(socket, 50 + index, 0x36, remoteStopRequestCodec.encode({ pileCode, gunCode }))
        await platform.waitForType(0x35, ({ sequence }) => sequence === 50 + index)
      }
      const bills = await Promise.all(transactionIds.map((transactionId) =>
        platform.waitForType(0x3b, ({ body }) => body.subarray(0, 16).equals(transactionId))))
      expect(bills.map(({ body }) => transactionRecordCodec.decode(body)).map((bill) => ({
        transactionId: bill.transactionId.toString('hex'), gunCode: bill.gunCode,
        energy: bill.totalEnergyTenThousandths,
      }))).toEqual([
        { transactionId: transactionIds[0]!.toString('hex'), gunCode: gunCodes[0], energy: 10_000n },
        { transactionId: transactionIds[1]!.toString('hex'), gunCode: gunCodes[1], energy: 10_000n },
      ])
      expect(gunCodes.map((gunCode) => runtime.guns.get(gunCode)?.gunState.phase)).toEqual([
        'idle', 'idle', 'idle', 'idle',
      ])
      expect([...runtime.billRetries.keys()].sort()).toEqual(transactionIds.map((id) => id.toString('hex')).sort())
    } finally {
      await runtime.stop()
      await platform.close()
    }
  })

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
