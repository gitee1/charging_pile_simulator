import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BillRecord } from '../../src/core/domain/gun-machine'
import type { BillingSnapshot } from '../../src/core/billing/engine'
import {
  billingModelRequestCodec,
  billingModelVerifyRequestCodec,
  billingModelVerifyResponseCodec,
  billingModelResponseCodec,
  createGunCode,
  createPileCode,
  MessageType,
  platformStartResponseCodec,
  realtimeDataCodec,
  remoteStartRequestCodec,
  remoteStartResponseCodec,
  remoteStopRequestCodec,
  remoteStopResponseCodec,
  realtimeRequestCodec,
  transactionRecordCodec,
  type GunCode,
} from '../../src/core/protocol/messages'
import { GunRuntime } from '../../src/main/runtime/gun-runtime'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'
import { InMemoryBillRetryRepository } from '../../src/main/persistence/bill-retry-repository'
import { FakePlatform } from './fake-platform'

afterEach(() => {
  vi.useRealTimers()
})

describe('real-time scheduling', () => {
  it('refreshes capped power for external billing snapshots before protocol estimates', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const parameters = { powerWatts: 120_000n, speed: 1, initialSoc: 20, targetSoc: 80, batteryCapacityDeciWh: 1_000_000n }
    let now = Date.parse('2026-07-18T10:00:00Z')
    const external: BillingSnapshot = {
      startTime: new Date(now), endTime: new Date(now), meterStart4: 0n, meterEnd4: 0n,
      totalEnergy4: 0n, totalLossEnergy4: 0n, totalAmount4: 0n, socPercent: 20,
      buckets: { sharp: { price5: 1n, energy4: 0n, lossEnergy4: 0n, amount4: 0n }, peak: { price5: 1n, energy4: 0n, lossEnergy4: 0n, amount4: 0n }, flat: { price5: 1n, energy4: 0n, lossEnergy4: 0n, amount4: 0n }, valley: { price5: 1n, energy4: 0n, lossEnergy4: 0n, amount4: 0n } },
    }
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'DC', ratedPowerWatts: 120_000n,
      billingModel: { modelCode: '0001' as never, sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never, peakElectricityRate: 1n as never, peakServiceRate: 1n as never, flatElectricityRate: 1n as never, flatServiceRate: 1n as never, valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never, lossPercent: 0 as never, periods: Array(48).fill(0) as never },
      scenarioParameters: () => parameters as never, snapshot: () => external, send: async () => undefined,
      now: () => now,
    })
    await runtime.dispatch({ type: 'plugIn', now })
    await runtime.dispatch({ type: 'remoteStart', now, request: { transactionId: Buffer.alloc(16, 0x6a), pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n } })
    await runtime.dispatch({ type: 'enterCharging', now })
    expect(runtime.snapshot()).toMatchObject({ requestedPowerWatts: '120000', effectivePowerWatts: '120000' })
    await runtime.updatePlatformSettings({ powerPercent: 50 }, now)
    expect(runtime.snapshot()).toMatchObject({ requestedPowerWatts: '120000', effectivePowerWatts: '60000' })
    expect(runtime.realtimeMessage().body.remainingMinutes).toBe(60)
    expect(runtime.dcDemandMessage().body.remainingMinutes).toBe(60)
    now += 1_000
    expect(runtime.realtimeMessage().body.remainingMinutes).toBe(60)
    expect(runtime.dcDemandMessage().body.remainingMinutes).toBe(60)
  })

  it('settles with the generated final snapshot when the runtime clock trails the last command', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const bills: BillRecord[] = []
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'AC', billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      onBill: (bill) => { bills.push(bill) },
      send: async () => undefined,
    })
    const now = Date.now()
    await runtime.dispatch({ type: 'plugIn', now })
    await runtime.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 0x42), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await runtime.dispatch({ type: 'enterCharging', now: now + 1 })

    await runtime.dispatch({ type: 'stopCharging', now, cause: 'disconnect' })

    expect(runtime.gunState.phase).toBe('idle')
    expect(bills).toHaveLength(1)
    expect(bills[0]?.record.stopReason).toBe(0x83)
  })

  it('derives snapshots from authoritative gun state', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'AC', billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      send: async () => undefined,
    })
    const transactionId = Buffer.alloc(16, 0x5a)
    const now = Date.now()
    await runtime.dispatch({ type: 'plugIn', now })
    await runtime.dispatch({ type: 'remoteStart', now, request: {
      transactionId, pileCode, gunCode,
      logicalCard: '0000000000000001' as never,
      physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await runtime.dispatch({ type: 'enterCharging', now: now + 1 })
    expect(runtime.snapshot()).toMatchObject({
      charging: true,
      transactionId: transactionId.toString('hex'),
      phase: 'charging',
    })
    await runtime.dispatch({ type: 'setFault', now: now + 2, fault: 'module-fault' })
    expect(runtime.snapshot()).toMatchObject({ charging: false, fault: 'module-fault', phase: 'idle' })
    await runtime.dispatch({ type: 'clearFault', now: now + 3 })
    expect(runtime.snapshot()).toMatchObject({ charging: false, fault: undefined, phase: 'idle' })
  })

  it('sends an immediate charging realtime report when platform start succeeds', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const sent: number[] = []
    const realtimeReports: ReturnType<typeof realtimeDataCodec.decode>[] = []
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'AC', billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      ratedPowerWatts: 7_000n,
      send: async (message) => {
        sent.push(message.type)
        if (message.type === MessageType.REALTIME_DATA) realtimeReports.push(message.body)
      },
    })
    runtime.startPeriodic()
    const now = Date.now()
    await runtime.dispatch({ type: 'plugIn', now })
    sent.length = 0
    await runtime.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 0x70), pileCode, gunCode,
      logicalCard: '0000000000000001' as never,
      physicalCard: Buffer.alloc(8), balance: 1_900n,
    } })
    await runtime.dispatch({ type: 'enterCharging', now: now + 1 })

    expect(sent).toEqual([MessageType.REMOTE_START_RESPONSE, MessageType.REALTIME_DATA])
    expect(realtimeReports.at(-1)).toMatchObject({ status: 3, gunAtHome: 0, pluggedIn: 1 })
    expect(runtime.snapshot()).toMatchObject({
      phase: 'charging',
      atHome: false,
      pluggedIn: true,
      transactionId: Buffer.alloc(16, 0x70).toString('hex'),
      outputVoltageTenths: 2200,
      outputCurrentTenths: 160,
      effectivePowerWatts: '7000',
      status: 3,
    })
  })

  it('does not report or settle over CNY 20 when a charging tick crosses the platform balance', async () => {
    vi.useFakeTimers()
    let now = Date.parse('2026-07-21T06:00:00Z')
    vi.setSystemTime(now)
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const bills: ReturnType<typeof transactionRecordCodec.decode>[] = []
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'AC',
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 100_000n as never, sharpServiceRate: 25_000n as never,
        peakElectricityRate: 100_000n as never, peakServiceRate: 0n as never,
        flatElectricityRate: 100_000n as never, flatServiceRate: 0n as never,
        valleyElectricityRate: 100_000n as never, valleyServiceRate: 0n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      ratedPowerWatts: 7_000n,
      billingSpeed: 3600,
      chargingRealtimeIntervalSeconds: 1,
      send: async (message) => {
        if (message.type === MessageType.TRANSACTION_RECORD) {
          bills.push(transactionRecordCodec.decode(transactionRecordCodec.encode(message.body)))
        }
      },
      now: () => now,
    })
    runtime.startPeriodic()
    await runtime.dispatch({ type: 'plugIn', now })
    const request = remoteStartRequestCodec.decode(remoteStartRequestCodec.encode({
      transactionId: Buffer.alloc(16, 0x71), pileCode, gunCode,
      logicalCard: '0000000000000001' as never,
      physicalCard: Buffer.alloc(8), balance: 2_000n,
    }))
    await runtime.dispatch({ type: 'remoteStart', now, request })
    await runtime.dispatch({ type: 'enterCharging', now })

    for (let tick = 0; tick < 2; tick += 1) {
      now += 1_000
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(runtime.gunState.phase).toBe('charging')
    expect(bills).toHaveLength(0)
    const beforeLimit = realtimeDataCodec.decode(realtimeDataCodec.encode(runtime.realtimeMessage().body))
    expect(beforeLimit.amountTenThousandths).toBe(175_000n)

    now += 1_000
    // A 0x12 poll can read current billing before the next periodic callback runs.
    const atLimit = realtimeDataCodec.decode(realtimeDataCodec.encode(runtime.realtimeMessage().body))
    await vi.advanceTimersByTimeAsync(1_000)

    expect(runtime.gunState.phase).toBe('idle')
    expect(bills).toHaveLength(1)
    expect(bills[0]).toMatchObject({
      stopReason: 0x43,
      totalAmountTenThousandths: 200_000n,
      totalEnergyTenThousandths: 160_000n,
      meterEndTenThousandths: 160_000n,
      sharp: { energyTenThousandths: 160_000n, lossEnergyTenThousandths: 160_000n, amountTenThousandths: 200_000n },
    })
    expect(atLimit).toMatchObject({ amountTenThousandths: 200_000n, energyTenThousandths: 160_000n })
  })

  it('caps a 0x32 VIN order even if rounded protocol energy would otherwise reprice over CNY 20', async () => {
    vi.useFakeTimers()
    let now = Date.parse('2026-12-18T07:13:59Z')
    vi.setSystemTime(now)
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('02')
    const bills: ReturnType<typeof transactionRecordCodec.decode>[] = []
    const reports: ReturnType<typeof realtimeDataCodec.decode>[] = []
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'DC', ratedPowerWatts: 10_000n,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 0n as never, sharpServiceRate: 0n as never,
        peakElectricityRate: 1_500_000n as never, peakServiceRate: 200_000n as never,
        flatElectricityRate: 0n as never, flatServiceRate: 0n as never,
        valleyElectricityRate: 0n as never, valleyServiceRate: 0n as never,
        lossPercent: 0 as never, periods: Array(48).fill(1) as never,
      },
      chargingRealtimeIntervalSeconds: 15,
      send: async (message) => {
        if (message.type === MessageType.REALTIME_DATA) {
          reports.push(realtimeDataCodec.decode(realtimeDataCodec.encode(message.body)))
        } else if (message.type === MessageType.TRANSACTION_RECORD) {
          bills.push(transactionRecordCodec.decode(transactionRecordCodec.encode(message.body)))
        }
      },
      now: () => now,
    })
    runtime.startPeriodic()
    await runtime.dispatch({ type: 'plugIn', now })
    await runtime.dispatch({ type: 'beginAuthorization', now, method: 'vin', request: {
      pileCode, gunCode, startMethod: 3, passwordRequired: 0, physicalCard: Buffer.alloc(8),
      passwordMd5: Buffer.alloc(16), vin: 'LDC123456789ABCDE',
    } })
    const response = platformStartResponseCodec.decode(platformStartResponseCodec.encode({
      transactionId: Buffer.alloc(16, 0x72), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, balance: 2_000n, result: 1, failureReason: 0,
    }))
    await runtime.dispatch({ type: 'authorizationResponse', now, response, generation: runtime.gunState.authAttempt!.generation })
    await runtime.dispatch({ type: 'enterCharging', now })

    // Replay the amounts on either side of the cap from a 10 kW VIN session.
    now += 420_254
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reports.at(-1)?.amountTenThousandths).toBe(198_453n)
    expect(bills).toHaveLength(0)

    now += 15_009
    await vi.advanceTimersByTimeAsync(15_000)
    expect(runtime.gunState.phase).toBe('idle')
    expect(bills).toHaveLength(1)
    expect(bills[0]).toMatchObject({
      transactionType: 5, stopReason: 0x43,
      totalAmountTenThousandths: 199_996n,
      totalEnergyTenThousandths: 11_764n,
      totalLossEnergyTenThousandths: 11_764n,
    })
    expect(reports.at(-1)).toMatchObject({
      status: 2, amountTenThousandths: 199_996n, energyTenThousandths: 11_764n,
    })
    expect(reports.every((report) => report.amountTenThousandths <= 200_000n)).toBe(true)
    const peak = bills[0]!.peak
    expect(peak.lossEnergyTenThousandths * peak.priceHundredThousandths).toBeLessThanOrEqual(200_000n * 100_000n)
  })

  it('preserves state and diagnostics when local bill persistence itself fails', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const events: string[] = []
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'AC', billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      send: async () => undefined,
      onBill: async () => { throw new Error('disk unavailable') },
      onEvent: ({ event }) => events.push(`${event.kind}:${event.detail ?? ''}`),
    })
    await runtime.dispatch({ type: 'plugIn', now: Date.now() })
    await runtime.dispatch({
      type: 'remoteStart', now: Date.now(), request: {
        transactionId: Buffer.from('11111111111111111111111111111111', 'hex'),
        pileCode, gunCode, logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8), balance: 1_000n,
      },
    })
    await runtime.dispatch({ type: 'enterCharging', now: Date.now() })

    await expect(runtime.dispatch({ type: 'localStop', now: Date.now() + 1 })).rejects.toThrow('disk unavailable')
    expect(runtime.gunState.phase).toBe('idle')
    expect(events).toContain('effect-application-failed:persistBill: disk unavailable')
  })

  it('turns a throwing final snapshot producer into settlement pending', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const events: string[] = []
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'AC',
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      snapshot: () => { throw new Error('meter unavailable') },
      onEvent: ({ event }) => events.push(`${event.kind}:${event.detail ?? ''}`),
      send: async () => undefined,
    })
    const now = Date.now()
    await runtime.dispatch({ type: 'plugIn', now })
    await runtime.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 0x44), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await runtime.dispatch({ type: 'enterCharging', now: now + 1 })
    await runtime.dispatch({ type: 'emergencyStop', now: now + 2 })
    expect(runtime.gunState.phase).toBe('settlement-pending')
    expect(events).toContain('snapshot-failed:meter unavailable')
  })

  it.each(['sync', 'async'] as const)('contains %s snapshot diagnostic observer failures', async (mode) => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new GunRuntime({
      pileCode, gunCode, pileType: 'AC',
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      snapshot: () => { throw new Error('meter unavailable') },
      onEvent: mode === 'sync'
        ? () => { throw new Error('diagnostic failed') }
        : async () => { throw new Error('diagnostic failed') },
      send: async () => undefined,
    })
    const now = Date.now()
    await runtime.dispatch({ type: 'plugIn', now })
    await runtime.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 0x45), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await runtime.dispatch({ type: 'enterCharging', now: now + 1 })
    await expect(runtime.dispatch({ type: 'unplug', now: now + 2 })).resolves.toBe(true)
    expect(runtime.gunState.phase).toBe('settlement-pending')
    await Promise.resolve()
  })

  it('drives startup, auth, unplugged, and settlement deadlines from one injected clock and scheduler', async () => {
    class ManualScheduler {
      now = Date.parse('2037-04-05T06:07:08.000Z')
      fired = 0
      private next = 1
      private readonly tasks = new Map<number, { dueAt: number; callback: () => void }>()
      private readonly cleared: Array<() => void> = []
      readonly api = {
        set: (callback: () => void, delayMs: number): unknown => {
          const handle = this.next++
          this.tasks.set(handle, { dueAt: this.now + delayMs, callback })
          return handle
        },
        clear: (handle: unknown): void => {
          const task = this.tasks.get(handle as number)
          if (task) this.cleared.push(task.callback)
          this.tasks.delete(handle as number)
        },
      }
      async advanceTo(target: number): Promise<void> {
        this.now = target
        const due = [...this.tasks.entries()].filter(([, task]) => task.dueAt <= target)
        for (const [handle, task] of due) {
          this.tasks.delete(handle)
          this.fired += 1
          task.callback()
        }
        await Promise.resolve()
        await Promise.resolve()
      }
      async fireLastCleared(): Promise<void> {
        this.cleared.at(-1)?.()
        await Promise.resolve()
        await Promise.resolve()
      }
      get activeCount(): number { return this.tasks.size }
    }
    const model = {
      modelCode: '0001' as never,
      sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
      peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
      flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
      valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
      lossPercent: 0 as never, periods: Array(48).fill(0) as never,
    }
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const request = (transactionByte: number) => ({
      transactionId: Buffer.alloc(16, transactionByte), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    })
    const create = () => {
      const scheduler = new ManualScheduler()
      const runtime = new GunRuntime({
        pileCode, gunCode, pileType: 'AC', billingModel: model,
        now: () => scheduler.now, scheduler: scheduler.api,
        send: async () => undefined,
      })
      return { scheduler, runtime }
    }

    const startup = create()
    await startup.runtime.dispatch({ type: 'plugIn', now: startup.scheduler.now })
    await startup.runtime.dispatch({ type: 'remoteStart', now: startup.scheduler.now, request: request(1) })
    await startup.scheduler.advanceTo(startup.scheduler.now + 89_999)
    expect(startup.runtime.gunState.phase).toBe('starting')
    await startup.scheduler.advanceTo(startup.scheduler.now + 1)
    await vi.waitFor(() => expect(startup.runtime.gunState.phase).toBe('idle'))
    expect(startup.scheduler.fired).toBe(1)

    const auth = create()
    await auth.runtime.dispatch({ type: 'plugIn', now: auth.scheduler.now })
    await auth.runtime.dispatch({ type: 'beginAuthorization', now: auth.scheduler.now, method: 'card', request: {
      pileCode, gunCode, startMethod: 1, passwordRequired: 0, physicalCard: Buffer.alloc(8),
      passwordMd5: Buffer.alloc(16), vin: '',
    } })
    await auth.scheduler.advanceTo(auth.scheduler.now + 29_999)
    expect(auth.runtime.gunState.authAttempt).toBeDefined()
    await auth.scheduler.advanceTo(auth.scheduler.now + 1)
    await vi.waitFor(() => expect(auth.runtime.gunState.authAttempt).toBeUndefined())
    expect(auth.scheduler.fired).toBe(1)

    const unplugged = create()
    await unplugged.runtime.dispatch({ type: 'remoteStart', now: unplugged.scheduler.now, request: request(2) })
    await unplugged.scheduler.advanceTo(unplugged.scheduler.now + 59_999)
    expect(unplugged.runtime.gunState.phase).toBe('waiting-for-plug')
    await unplugged.scheduler.advanceTo(unplugged.scheduler.now + 1)
    await vi.waitFor(() => expect(unplugged.runtime.gunState.phase).toBe('idle'))
    expect(unplugged.scheduler.fired).toBe(1)

    const settlement = create()
    await settlement.runtime.dispatch({ type: 'plugIn', now: settlement.scheduler.now })
    await settlement.runtime.dispatch({ type: 'remoteStart', now: settlement.scheduler.now, request: request(3) })
    await settlement.runtime.dispatch({ type: 'enterCharging', now: settlement.scheduler.now })
    const stale = settlement.runtime.gunState.startAttempt!.snapshot
    settlement.scheduler.now += 1_000
    await settlement.runtime.dispatch({ type: 'localStop', now: settlement.scheduler.now, snapshot: stale })
    expect(settlement.runtime.gunState.phase).toBe('settlement-pending')
    await settlement.scheduler.advanceTo(settlement.scheduler.now + 29_999)
    expect(settlement.runtime.gunState.phase).toBe('settlement-pending')
    await settlement.scheduler.advanceTo(settlement.scheduler.now + 1)
    await vi.waitFor(() => expect(settlement.runtime.gunState.phase).toBe('idle'))
    expect(settlement.scheduler.fired).toBe(1)
    await settlement.scheduler.advanceTo(settlement.scheduler.now + 60_000)
    expect(settlement.scheduler.fired).toBe(1)

    const cancelled = create()
    const originalStart = cancelled.scheduler.now
    await cancelled.runtime.dispatch({ type: 'remoteStart', now: originalStart, request: request(4) })
    cancelled.scheduler.now += 10_000
    await cancelled.runtime.dispatch({ type: 'plugIn', now: cancelled.scheduler.now })
    expect(cancelled.runtime.gunState.phase).toBe('starting')
    cancelled.scheduler.now = originalStart + 60_000
    await cancelled.scheduler.fireLastCleared()
    expect(cancelled.runtime.gunState.phase).toBe('starting')
    expect(cancelled.scheduler.fired).toBe(0)
    cancelled.runtime.stop()

    const ownership = create()
    await ownership.runtime.dispatch({
      type: 'remoteStart', now: ownership.scheduler.now, request: request(5),
    })
    await ownership.runtime.dispatch({
      type: 'setFault', now: ownership.scheduler.now, fault: 'module-fault',
    })
    await ownership.runtime.dispatch({ type: 'clearFault', now: ownership.scheduler.now })
    await ownership.runtime.dispatch({
      type: 'remoteStart', now: ownership.scheduler.now, request: request(6),
    })
    expect(ownership.runtime.gunState.phase).toBe('waiting-for-plug')
    expect(ownership.scheduler.activeCount).toBe(1)
    await ownership.scheduler.fireLastCleared()
    expect(ownership.runtime.gunState.phase).toBe('waiting-for-plug')
    expect(ownership.scheduler.activeCount).toBe(1)
    ownership.runtime.stop()
    expect(ownership.scheduler.activeCount).toBe(0)
    await ownership.scheduler.advanceTo(ownership.scheduler.now + 60_000)
    expect(ownership.runtime.gunState.phase).toBe('waiting-for-plug')
    expect(ownership.scheduler.fired).toBe(0)
  })

  it('uses five minutes while idle and fifteen seconds while charging', async () => {
    vi.useFakeTimers()
    const sent: number[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'AC',
      send: async (message) => void sent.push(message.type),
    })

    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(sent).toEqual([MessageType.REALTIME_DATA])

    runtime.setCharging(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent.slice(-1)).toEqual([MessageType.REALTIME_DATA])
    runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses configured realtime cadences for idle and charging periodic reports', async () => {
    vi.useFakeTimers()
    const sent: number[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'AC',
      idleRealtimeIntervalSeconds: 2,
      chargingRealtimeIntervalSeconds: 3,
      send: async (message) => void sent.push(message.type),
    })

    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(1_999)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual([MessageType.REALTIME_DATA])

    runtime.setCharging(true)
    await vi.advanceTimersByTimeAsync(2_999)
    expect(sent).toEqual([MessageType.REALTIME_DATA])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual([MessageType.REALTIME_DATA, MessageType.REALTIME_DATA])
    runtime.stop()
  })

  it('sends one idle realtime report immediately after a successful platform login', async () => {
    const platform = new FakePlatform()
    const port = await platform.listen()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [gunCode],
      host: '127.0.0.1',
      port,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      idleRealtimeIntervalSeconds: 300,
      chargingRealtimeIntervalSeconds: 15,
    })
    try {
      await runtime.start()
      const realtimeFrame = await platform.waitForType(MessageType.REALTIME_DATA)
      const realtime = realtimeDataCodec.decode(realtimeFrame.body)
      expect(realtime).toMatchObject({
        pileCode,
        gunCode,
        status: 2,
        gunAtHome: 1,
        pluggedIn: 0,
      })
      expect(platform.frames.map(({ type }) => type)).toContain(MessageType.REALTIME_DATA)
    } finally {
      await runtime.stop()
      await platform.close()
    }
  })

  it('keeps 0x03 heartbeat gun status normal while charging and reports fault only for real faults', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [gunCode],
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    const internals = runtime as unknown as {
      readonly transport: { readonly options: { readonly gunStatus?: (gunCode: GunCode) => 0 | 1 } }
      gun(gunCode: GunCode): GunRuntime
    }
    const gunStatus = internals.transport.options.gunStatus
    expect(gunStatus).toBeDefined()

    const gun = internals.gun(gunCode) as unknown as { state: GunRuntime['gunState']; readonly gunState: GunRuntime['gunState'] }
    gun.state = { ...gun.gunState, phase: 'charging', fault: undefined, emergencyStopped: false }

    expect(gun.gunState).toMatchObject({ phase: 'charging', fault: undefined })
    expect(gunStatus?.(gunCode)).toBe(0)

    gun.state = { ...gun.gunState, phase: 'idle', fault: 'device-fault' }

    expect(gun.gunState).toMatchObject({ phase: 'idle', fault: 'device-fault' })
    expect(gunStatus?.(gunCode)).toBe(1)
  })

  it('sends realtime data immediately after idle physical state changes', async () => {
    const sent: Array<{ type: number; pluggedIn: number; gunAtHome: number; status: number }> = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'AC',
      send: async (message) => {
        if (message.type === MessageType.REALTIME_DATA) {
          sent.push({
            type: message.type,
            pluggedIn: message.body.pluggedIn,
            gunAtHome: message.body.gunAtHome,
            status: message.body.status,
          })
        }
      },
    })

    runtime.startPeriodic()
    await runtime.dispatch({ type: 'takeGun', now: Date.now() })
    await runtime.dispatch({ type: 'plugIn', now: Date.now() })
    await runtime.dispatch({ type: 'unplug', now: Date.now() })
    await runtime.dispatch({ type: 'returnGun', now: Date.now() })

    expect(sent.map(({ type }) => type)).toEqual([
      MessageType.REALTIME_DATA,
      MessageType.REALTIME_DATA,
      MessageType.REALTIME_DATA,
      MessageType.REALTIME_DATA,
    ])
    expect(sent.map(({ pluggedIn, gunAtHome }) => ({ pluggedIn, gunAtHome }))).toEqual([
      { pluggedIn: 0, gunAtHome: 0 },
      { pluggedIn: 1, gunAtHome: 0 },
      { pluggedIn: 0, gunAtHome: 0 },
      { pluggedIn: 0, gunAtHome: 1 },
    ])
  })

  it('sends emergency-stop changes immediately in 0x13 hardware faults', async () => {
    const sent: Array<{ type: number; emergencyStop: boolean; status: number; hardwareFaultHex: string }> = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'AC',
      send: async (message) => {
        if (message.type === MessageType.REALTIME_DATA) {
          const realtime = realtimeDataCodec.decode(realtimeDataCodec.encode(message.body))
          sent.push({
            type: message.type,
            emergencyStop: realtime.hardwareFaults.emergencyStop,
            status: realtime.status,
            hardwareFaultHex: realtimeDataCodec.encode(message.body).subarray(58, 60).toString('hex'),
          })
        }
      },
    })

    runtime.startPeriodic()
    await runtime.dispatch({ type: 'emergencyStop', now: Date.now() })
    await runtime.dispatch({ type: 'resetEmergencyStop', now: Date.now() })

    expect(sent).toEqual([
      { type: MessageType.REALTIME_DATA, emergencyStop: true, status: 1, hardwareFaultHex: '0200' },
      { type: MessageType.REALTIME_DATA, emergencyStop: false, status: 2, hardwareFaultHex: '0000' },
    ])
  })

  it('sends DC BMS demand and information only for charging DC guns', async () => {
    vi.useFakeTimers()
    const sent: number[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'DC',
      send: async (message) => void sent.push(message.type),
    })
    runtime.setCharging(true)
    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent).toEqual([0x13, 0x23, 0x25])
  })

  it('does not let an old delayed periodic tick send DC follow-ups or disturb a restart', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const sent: number[] = []
    let delayFirst = true
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'), gunCode: createGunCode('01'), pileType: 'DC',
      send: async (message) => {
        sent.push(message.type)
        if (delayFirst) { delayFirst = false; await gate }
      },
    })
    runtime.setCharging(true)
    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent).toEqual([0x13])
    runtime.stopPeriodic()
    runtime.startPeriodic()
    release()
    await Promise.resolve()
    await Promise.resolve()
    expect(sent).toEqual([0x13])
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent).toEqual([0x13, 0x13, 0x23, 0x25])
    runtime.stop()
  })

  it('does not let an awaited idle tick reschedule over a charging cadence change', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const sent: number[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'), gunCode: createGunCode('01'), pileType: 'DC',
      send: async (message) => { sent.push(message.type); if (sent.length === 1) await gate },
    })
    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(300_000)
    runtime.setCharging(true)
    release()
    await Promise.resolve()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent).toEqual([0x13, 0x13, 0x23, 0x25])
    expect(vi.getTimerCount()).toBe(1)
    runtime.stop()
  })

  it('cancels cadence on disconnect and restores one copy of each DC stream after relogin', async () => {
    vi.useFakeTimers()
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> {
        this.writes.push(type)
        return this.writes.length - 1
      }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'),
      pileType: 'DC',
      gunCodes: [gunCode],
      transport,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    const periodic = () => transport.writes.filter((type) => [0x13, 0x23, 0x25].includes(type))
    runtime.guns.get(gunCode)?.setCharging(true)
    expect(periodic()).toEqual([0x13])
    await vi.advanceTimersByTimeAsync(15_000)
    expect(periodic()).toEqual([0x13, 0x13, 0x23, 0x25])

    transport.emit('recovering', new Error('socket dropped'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(periodic()).toHaveLength(4)

    transport.emit('online')
    transport.emit('online')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(periodic()).toEqual([0x13, 0x13, 0x23, 0x25, 0x13, 0x13, 0x13, 0x23, 0x25])
    await runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rebinds exactly one transport listener set across start-stop-start', async () => {
    class Transport extends EventEmitter {
      starts = 0
      stops = 0
      async start(): Promise<void> { this.starts += 1 }
      async stop(): Promise<void> { this.stops += 1 }
      async writeActive(): Promise<number> { return 0 }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'), pileType: 'AC',
      gunCodes: [createGunCode('01')], transport, billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await Promise.all([runtime.start(), runtime.start()])
    expect(transport.starts).toBe(1)
    expect(transport.listenerCount('frame')).toBe(1)
    await runtime.stop()
    expect(transport.listenerCount('frame')).toBe(0)
    await runtime.start()
    expect(transport.starts).toBe(2)
    expect(transport.listenerCount('frame')).toBe(1)
    await Promise.all([runtime.stop(), runtime.stop()])
    expect(transport.stops).toBe(2)
    expect(transport.listenerCount('frame')).toBe(0)
  })

  it('serializes start and stop across repository and transport lifecycle flights', async () => {
    let releaseInitialize!: () => void
    const initializeGate = new Promise<void>((resolve) => { releaseInitialize = resolve })
    let releaseStop!: () => void
    const stopGate = new Promise<void>((resolve) => { releaseStop = resolve })
    class Transport extends EventEmitter {
      starts = 0
      stops = 0
      async start(): Promise<void> { this.starts += 1 }
      async stop(): Promise<void> { this.stops += 1; await stopGate }
      async writeActive(): Promise<number> { return 0 }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const repository = {
      initialize: () => initializeGate,
      list: () => [], read: () => undefined,
      compareAndSet: async () => true,
    }
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'), pileType: 'AC',
      gunCodes: [createGunCode('01')], transport, billRetryRepository: repository,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    const starting = runtime.start()
    const stopping = runtime.stop()
    expect(runtime.stop()).toBe(stopping)
    const restarting = runtime.start()
    expect(restarting).not.toBe(starting)
    await Promise.resolve()
    expect(transport.stops).toBe(0)
    releaseInitialize()
    await starting
    await vi.waitFor(() => expect(transport.stops).toBe(1))
    await Promise.resolve()
    expect(transport.starts).toBe(1)
    releaseStop()
    await stopping
    await restarting
    expect(transport.starts).toBe(2)
    expect(transport.listenerCount('frame')).toBe(1)
    await runtime.stop()
    expect(transport.listenerCount('frame')).toBe(0)
  })

  it('continues domain charging offline and recovers active data before rate verification', async () => {
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> { this.writes.push(type); return this.writes.length - 1 }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], transport,
      disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    const now = Date.now()
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 7), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    transport.emit('recovering', new Error('offline'))
    expect(gun.gunState.phase).toBe('charging')
    transport.writes.length = 0
    transport.emit('online')
    await vi.waitFor(() => expect(transport.writes.slice(0, 2)).toEqual([0x13, 0x05]))
    await runtime.stop()
  })

  it('settles an active order with 0x83 under stop-immediately disconnect policy', async () => {
    class Transport extends EventEmitter {
      offline = false
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(): Promise<number> { if (this.offline) throw new Error('offline'); return 0 }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], transport,
      now: () => now + 2,
      disconnectPolicy: 'STOP_IMMEDIATELY', billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    const now = Date.now()
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 8), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } }).catch(() => undefined)
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    transport.offline = true
    transport.emit('recovering', new Error('offline'))
    await vi.waitFor(() => expect(gun.gunState.phase).toBe('idle'))
    await vi.waitFor(() => expect([...runtime.billRetries.values()][0]?.bill.record.stopReason).toBe(0x83))
    transport.offline = false
    transport.emit('online')
    await vi.waitFor(() => expect(runtime.protocolEvents.some(({ detail }) => detail?.includes('Disconnect settlement failed'))).toBe(true))
    await runtime.stop()
  })

  it('awaits an in-flight disconnect settlement before rapid reconnect recovery', async () => {
    let releasePersist!: () => void
    const persistGate = new Promise<void>((resolve) => { releasePersist = resolve })
    class Repository extends InMemoryBillRetryRepository {
      override async compareAndSet(next: Parameters<InMemoryBillRetryRepository['compareAndSet']>[0], expected?: Parameters<InMemoryBillRetryRepository['compareAndSet']>[1]): Promise<boolean> {
        if (expected === undefined) await persistGate
        return super.compareAndSet(next, expected)
      }
    }
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> { this.writes.push(type); return this.writes.length - 1 }
      async writeResponse(_sequence: number, type: number): Promise<void> { this.writes.push(type) }
    }
    const transport = new Transport()
    const repository = new Repository()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], transport,
      disconnectPolicy: 'STOP_IMMEDIATELY', billRetryRepository: repository,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    const now = Date.now()
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 9), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    transport.writes.length = 0
    transport.emit('recovering', new Error('offline'))
    transport.emit('online')
    await Promise.resolve()
    expect(transport.writes).not.toContain(0x05)
    releasePersist()
    await vi.waitFor(() => {
      expect(transport.writes).toContain(0x05)
      expect(repository.list()[0]?.bill.record.stopReason).toBe(0x83)
    })
    expect(transport.writes.indexOf(0x3b)).toBeLessThan(transport.writes.indexOf(0x05))
    await runtime.stop()
  })

  it('retries a failed disconnect bill persist before recovery and sends one bill', async () => {
    class Repository extends InMemoryBillRetryRepository {
      available = false
      override compareAndSet(next: Parameters<InMemoryBillRetryRepository['compareAndSet']>[0], expected?: Parameters<InMemoryBillRetryRepository['compareAndSet']>[1]): Promise<boolean> {
        if (expected === undefined && !this.available) return Promise.reject(new Error('disk unavailable'))
        return super.compareAndSet(next, expected)
      }
    }
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> { this.writes.push(type); return this.writes.length - 1 }
      async writeResponse(): Promise<void> {}
    }
    const repository = new Repository()
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const now = Date.now()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], transport,
      now: () => now + 2,
      disconnectPolicy: 'STOP_IMMEDIATELY', billRetryRepository: repository,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({ type: 'remoteStart', now, request: {
      transactionId: Buffer.alloc(16, 0x55), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: now + 1 })
    transport.emit('recovering', new Error('offline'))
    await vi.waitFor(() => expect(gun.gunState.phase).toBe('idle'))
    repository.available = true
    transport.emit('online')
    await vi.waitFor(() => expect(transport.writes).toContain(0x05))
    expect(transport.writes.filter((type) => type === 0x3b)).toHaveLength(1)
    expect(repository.list()).toHaveLength(1)
    await runtime.stop()
  })

  it('keeps remote and local starts gated until the billing model verifies', async () => {
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [gunCode],
      transport,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never,
        sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never,
        peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never,
        flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never,
        valleyServiceRate: 1n as never,
        lossPercent: 0 as never,
        periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    transport.emit('frame', {
      sequence: 91,
      encryption: 0,
      type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId: Buffer.alloc(16, 1),
        pileCode,
        gunCode,
        logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8),
        balance: 100n,
      }),
    })
    await vi.waitFor(() => expect(transport.writes.some(({ sequence, type }) => sequence === 91 && type === 0x33)).toBe(true))
    expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8))).toBe(false)
    expect(await runtime.beginAuthorization(gunCode, 'vin', 'SIMULATOR00000001')).toBe(false)
    expect(transport.writes.filter((entry) => entry.type === 0x31)).toHaveLength(0)

    transport.emit('frame', {
      sequence: 92,
      encryption: 0,
      type: 0x06,
      body: billingModelVerifyResponseCodec.encode({
        pileCode,
        modelCode: '0001' as never,
        result: 0,
      }),
    })
    await Promise.resolve()
    expect(runtime.billingModelValid).toBe(true)
    await runtime.stop()
  })

  it('reuses platform request sequences for valid remote start and stop responses', async () => {
    let now = Date.parse('2031-02-03T04:05:06.000Z')
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer; active: boolean }> = []
      private nextActive = 0
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        const sequence = this.nextActive++
        this.writes.push({ sequence, type, body, active: true })
        return sequence
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body, active: false })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const model = {
      modelCode: '0001' as never,
      sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
      peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
      flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
      valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
      lossPercent: 0 as never, periods: Array(48).fill(0) as never,
    }
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model,
      now: () => now,
    })
    await runtime.start()
    transport.emit('frame', {
      sequence: 90, encryption: 0, type: 0x06,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await runtime.plugIn(gunCode)
    const activeBeforeStart = transport.writes.filter(({ active }) => active).length
    transport.emit('frame', {
      sequence: 700,
      encryption: 0,
      type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId: Buffer.from('11111111111111111111111111111111', 'hex'),
        pileCode,
        gunCode,
        logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8),
        balance: 100n,
      }),
    })
    await vi.waitFor(() => expect(transport.writes.some(({ type }) => type === 0x33)).toBe(true))
    expect(transport.writes.find(({ type }) => type === 0x33)).toMatchObject({ sequence: 700, active: false })
    expect(transport.writes.filter(({ active }) => active).length).toBe(activeBeforeStart + 1)
    expect(transport.writes.filter(({ active }) => active).at(-1)?.type).toBe(MessageType.REALTIME_DATA)

    now += 1
    now += 1_000
    const writesBeforeStop = transport.writes.length
    transport.emit('frame', {
      sequence: 701,
      encryption: 0,
      type: 0x36,
      body: remoteStopRequestCodec.encode({ pileCode, gunCode }),
    })
    await vi.waitFor(() => expect(transport.writes.some(({ type }) => type === 0x35)).toBe(true))
    expect(transport.writes.find(({ type }) => type === 0x35)).toMatchObject({ sequence: 701, active: false })
    await vi.waitFor(() => expect([...runtime.billRetries.values()][0]?.automaticAttempts).toBe(1))
    expect(transport.writes.slice(writesBeforeStop).map(({ type }) => type)).toEqual([0x35, 0x13, 0x3b])
    await runtime.stop()
  })

  it('requests an inconsistent model once, records illegal responses, and accepts 0x0A', async () => {
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const model = {
      modelCode: '0001' as never,
      sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
      peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
      flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
      valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
      lossPercent: 0 as never, periods: Array(48).fill(0) as never,
    }
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model })
    await runtime.start()
    await vi.waitFor(() => expect(transport.writes.some((entry) => entry.type === 0x05)).toBe(true))
    const verifyRequest = transport.writes.find((entry) => entry.type === 0x05)
    expect(verifyRequest).toBeDefined()
    expect(billingModelVerifyRequestCodec.decode(verifyRequest!.body)).toEqual({ pileCode, modelCode: model.modelCode })

    const inconsistent = billingModelVerifyResponseCodec.encode({
      pileCode, modelCode: '0002' as never, result: 1,
    })
    transport.emit('frame', { sequence: 1, encryption: 0, type: 0x06, body: inconsistent })
    transport.emit('frame', { sequence: 2, encryption: 0, type: 0x06, body: inconsistent })
    await Promise.resolve()
    expect(transport.writes.filter((entry) => entry.type === 0x09)).toHaveLength(1)
    const modelRequest = transport.writes.find((entry) => entry.type === 0x09)
    expect(modelRequest).toBeDefined()
    expect(billingModelRequestCodec.decode(modelRequest!.body)).toEqual({ pileCode })

    transport.emit('frame', { sequence: 3, encryption: 0, type: 0x06, body: Buffer.alloc(1) })
    await Promise.resolve()
    expect(runtime.billingModelValid).toBe(false)
    expect(runtime.protocolEvents.some((entry) => entry.direction === 'error')).toBe(true)

    const downloadedModel = {
      ...model,
      modelCode: '0002' as never,
      sharpElectricityRate: 12345n as never,
      periods: Array.from({ length: 48 }, (_, index) => index % 4) as never,
    }
    transport.emit('frame', {
      sequence: 4, encryption: 0, type: 0x0a,
      body: billingModelResponseCodec.encode({ pileCode, ...downloadedModel }),
    })
    await Promise.resolve()
    expect(runtime.billingModelValid).toBe(true)
    expect(runtime.platformSettingsSnapshot().billingModel).toMatchObject({
      modelCode: downloadedModel.modelCode,
      sharpElectricityRate: String(downloadedModel.sharpElectricityRate),
      periods: downloadedModel.periods,
    })

    transport.emit('frame', {
      sequence: 555, encryption: 0, type: 0x12,
      body: realtimeRequestCodec.encode({ pileCode, gunCode }),
    })
    await Promise.resolve()
    expect(transport.writes.at(-1)).toMatchObject({ sequence: 555, type: 0x13 })
    await runtime.stop()
  })

  it('keeps a valid billing gate open after malformed non-model or wrong-gun business frames', async () => {
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const model = {
      modelCode: '0001' as never,
      sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
      peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
      flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
      valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
      lossPercent: 0 as never, periods: Array(48).fill(0) as never,
    }
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model })
    await runtime.start()
    transport.emit('frame', {
      sequence: 1, encryption: 0, type: 0x06,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))

    transport.emit('frame', { sequence: 2, encryption: 0, type: 0x12, body: Buffer.alloc(1) })
    transport.emit('frame', {
      sequence: 3, encryption: 0, type: 0x36,
      body: remoteStopRequestCodec.encode({ pileCode, gunCode: createGunCode('02') }),
    })
    await vi.waitFor(() => expect(runtime.protocolEvents.filter(({ direction }) => direction === 'error').length).toBeGreaterThanOrEqual(1))
    await vi.waitFor(() => expect(transport.writes.some(({ sequence, type }) => sequence === 3 && type === 0x35)).toBe(true))
    const wrongStop = transport.writes.find(({ sequence, type }) => sequence === 3 && type === 0x35)
    expect(remoteStopResponseCodec.decode(wrongStop!.body)).toMatchObject({
      pileCode, gunCode: createGunCode('02'), result: 0, failureReason: 1,
    })
    const wrongTargets = [
      { sequence: 5, pileCode: createPileCode('10000000000099'), gunCode },
      { sequence: 6, pileCode, gunCode: createGunCode('02') },
    ]
    for (const target of wrongTargets) {
      transport.emit('frame', {
        sequence: target.sequence, encryption: 0, type: 0x34,
        body: remoteStartRequestCodec.encode({
          transactionId: Buffer.alloc(16, target.sequence), pileCode: target.pileCode, gunCode: target.gunCode,
          logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
        }),
      })
    }
    await vi.waitFor(() => expect(transport.writes.filter(({ type }) => type === 0x33).length).toBe(2))
    for (const target of wrongTargets) {
      const response = transport.writes.find(({ sequence, type }) => sequence === target.sequence && type === 0x33)!
      expect(remoteStartResponseCodec.decode(response.body)).toMatchObject({
        pileCode: target.pileCode, gunCode: target.gunCode, result: 0, failureReason: 1,
      })
    }
    expect(runtime.billRetries.size).toBe(0)
    expect(runtime.billingModelValid).toBe(true)

    await runtime.plugIn(gunCode)
    transport.emit('frame', {
      sequence: 4, encryption: 0, type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId: Buffer.from('11111111111111111111111111111111', 'hex'),
        pileCode, gunCode, logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      }),
    })
    await vi.waitFor(() => expect(transport.writes.some(({ sequence, type }) => sequence === 4 && type === 0x33)).toBe(true))
    expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging')
    await runtime.stop()
  })

  it('throttles UI snapshots without dropping protocol events', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [gunCode],
      transport,
      snapshotIntervalMs: 250,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    const body = realtimeRequestCodec.encode({ pileCode, gunCode })
    transport.emit('frame', { sequence: 701, encryption: 0, type: 0x12, body })
    transport.emit('frame', { sequence: 702, encryption: 0, type: 0x12, body })
    await Promise.resolve()

    expect(runtime.snapshot()).toBeDefined()
    expect(runtime.snapshot()).toBeUndefined()
    expect(runtime.protocolEvents.filter(({ direction, type }) => direction === 'in' && type === 0x12)).toHaveLength(2)
    expect(runtime.protocolEvents.filter(({ direction, type }) => direction === 'out' && type === 0x13)).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(250)
    expect(runtime.snapshot()).toBeDefined()
    await runtime.stop()
  })

  it('delivers every protocol event to the sink while exposing a bounded owned ring', async () => {
    class Transport extends EventEmitter {
      readonly protocolFrameEvents = true
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(): Promise<number> { return 0 }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const sinkEvents: unknown[] = []
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'), pileType: 'AC',
      gunCodes: [createGunCode('01')], transport, billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
      protocolEventLimit: 3,
      protocolEventSink: { append: (event) => void sinkEvents.push(event) },
    })
    await runtime.start()
    for (let sequence = 0; sequence < 5; sequence += 1) {
      transport.emit('protocolFrame', {
        at: sequence, direction: 'tx', rawHex: `0${sequence}`, sequence,
        type: MessageType.HEARTBEAT_REQUEST, crc: 'valid',
      })
    }
    expect(sinkEvents).toHaveLength(5)
    expect(runtime.protocolEvents.map(({ sequence }) => sequence)).toEqual([2, 3, 4])
    const exposed = runtime.protocolEvents as unknown as Array<{ detail?: string }>
    exposed[0]!.detail = 'mutated'
    exposed.push({ detail: 'injected' })
    expect(runtime.protocolEvents).toHaveLength(3)
    expect(runtime.protocolEvents[0]?.detail).not.toBe('mutated')
    await runtime.stop()
  })

  it('contains synchronous and asynchronous protocol sink failures without recursion', async () => {
    class Transport extends EventEmitter {
      readonly protocolFrameEvents = true
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async writeActive(): Promise<number> { return 0 }
      async writeResponse(): Promise<void> {}
    }
    let calls = 0
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'), pileType: 'AC', gunCodes: [createGunCode('01')],
      transport, protocolEventSink: {
        append: () => {
          calls += 1
          if (calls === 1) throw new Error('sync sink')
          if (calls === 2) return Promise.reject(new Error('async sink'))
        },
      },
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    transport.emit('protocolFrame', { at: 1, direction: 'tx', rawHex: '01', crc: 'valid' })
    transport.emit('protocolFrame', { at: 2, direction: 'tx', rawHex: '02', crc: 'valid' })
    await vi.waitFor(() => expect(runtime.protocolEvents.filter(({ detail }) => detail?.includes('sink-failed'))).toHaveLength(2))
    expect(calls).toBe(2)
    await runtime.stop()
  })

  it('records an online initialization write failure instead of leaking a rejected listener promise', async () => {
    class Transport extends EventEmitter {
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(): Promise<number> { throw new Error('verify write failed') }
      async writeResponse(): Promise<void> {}
    }
    const pileCode = createPileCode('10000000000001')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [createGunCode('01')],
      transport: new Transport(),
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    await vi.waitFor(() => expect(runtime.protocolEvents).toContainEqual(expect.objectContaining({
      direction: 'error', detail: 'verify write failed',
    })))
    await runtime.stop()
  })

  it('records periodic write failures and retains one cadence timer', async () => {
    vi.useFakeTimers()
    const events: string[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'AC',
      send: async () => { throw new Error('periodic write failed') },
      onEvent: ({ event }) => events.push(`${event.kind}: ${event.detail}`),
    })
    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(events).toEqual(['periodic-send-failed: periodic write failed'])
    expect(vi.getTimerCount()).toBe(1)
    runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['sync', 'async'] as const)('contains %s periodic diagnostic failures at the timer boundary', async (mode) => {
    vi.useFakeTimers()
    let sends = 0
    const unhandled: unknown[] = []
    const onUnhandled = (error: unknown): void => { unhandled.push(error) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const runtime = new GunRuntime({
        pileCode: createPileCode('10000000000001'), gunCode: createGunCode('01'), pileType: 'AC',
        send: async () => { sends += 1; throw new Error('periodic write failed') },
        onEvent: mode === 'sync'
          ? () => { throw new Error('sync diagnostic failed') }
          : async () => { throw new Error('async diagnostic failed') },
      })
      runtime.startPeriodic()
      await vi.advanceTimersByTimeAsync(600_000)
      await Promise.resolve()
      expect(sends).toBe(2)
      expect(unhandled).toHaveLength(0)
      expect(vi.getTimerCount()).toBe(1)
      runtime.stop()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
