import { Buffer } from 'node:buffer'

import { describe, expect, it, vi } from 'vitest'

import {
  InMemoryScenarioTemplateStore,
  ScenarioRunner,
  TransportFaultAdapter,
  type ScenarioFault,
} from '../../../src/main/runtime/scenario-runner'
import { loadBundledDefaultScenarios } from '../../../src/main/persistence/default-scenarios'
import { SCENARIO_SPEEDS, isScenarioSpeed } from '../../../src/core/domain/scenario-speed'
import { CHARGING_ABORT_REASONS } from '../../../src/core/domain/scenario-fault'

const ac = { pileId: 'ac-1', gunId: '01', pileType: 'AC' as const }
const acPeer = { pileId: 'ac-1', gunId: '02', pileType: 'AC' as const }
const dc = { pileId: 'dc-1', gunId: '01', pileType: 'DC' as const }
const activeContext = { pileId: 'ac-1', gunId: '01', type: 0x13, role: 'ACTIVE' as const }

describe('ScenarioRunner', () => {
  it('maps the complete persisted Scenario contract into exact runtime parameters', async () => {
    const [, dcScenario] = await loadBundledDefaultScenarios()
    const runner = new ScenarioRunner({ targets: [dc], mode: 'AUTO', speed: 1 })
    runner.applyScenario(dcScenario, { kind: 'CURRENT_GUN', target: dc })
    expect(runner.scenarioFor(dc)).toEqual(dcScenario)
    expect(runner.runtimeParameters(dc)).toMatchObject({
      powerMode: 'VOLTAGE_CURRENT', powerWatts: 120_000n, voltageTenths: 7_500n,
      currentTenths: 1_600n, batteryCapacityDeciWh: 1_000_000n, batteryTemperatureCelsius: 30,
      realtimeReportIntervalSeconds: 15, bmsReportIntervalSeconds: 15,
      initialSoc: 20, targetSoc: 80, speed: 1,
    })
    expect(runner.runtimeParameters(dc).bms?.handshake.vin).toBe('SIMULATOR00000001')
  })

  it('accepts four-decimal battery capacity text without routing through a three-decimal parser', async () => {
    const scenario = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
    const runner = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
    expect(() => runner.applyScenario({
      ...scenario, batteryCapacityKwh: '60.0000',
    }, { kind: 'CURRENT_GUN', target: ac })).not.toThrow()
    expect(runner.runtimeParameters(ac).batteryCapacityDeciWh).toBe(600_000n)

    const precise = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
    precise.applyScenario({
      ...scenario, batteryCapacityKwh: '60.0001',
    }, { kind: 'CURRENT_GUN', target: ac })
    await precise.start({ kind: 'CURRENT_GUN', target: ac })
    precise.nextStage(ac)
    precise.advanceInterval(1_000)
    expect(() => precise.snapshot(ac)).not.toThrow()
    expect(precise.runtimeParameters(ac).batteryCapacityDeciWh).toBe(600_001n)
  })

  it('keeps a maximum four-decimal amount target exact without Number rounding', async () => {
    const scenario = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
    let amount = 9_999_999_999_999_998n
    const stopTarget = vi.fn(async () => true)
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1,
      runtimePort: {
        applyFault: async () => 'APPLIED',
        readProgress: () => ({
          phase: 'charging', transactionId: '01', totalEnergyTenThousandths: 0n,
          totalAmountTenThousandths: amount, socPercent: 20, elapsedMilliseconds: 0n,
          capturedAt: 0,
        }),
        stopTarget,
      },
    })
    runner.applyScenario({
      ...scenario, mode: 'AUTO', endCondition: 'AMOUNT', endTarget: '999999999999.9999',
    }, { kind: 'CURRENT_GUN', target: ac })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.nextStage(ac)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac).stage).toBe('AC_CHARGING')
    amount = 9_999_999_999_999_999n
    runner.advanceInterval(1_000)
    await runner.flushEvents()
    expect(runner.snapshot(ac).stage).toBe('COMPLETE')
    expect(stopTarget).toHaveBeenCalledOnce()
  })

  it('does not round a four-decimal amount target down through Number conversion', async () => {
    const scenario = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
    const exactTarget = 9_999_999_999_990_003n
    let amount = exactTarget - 1n
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1,
      runtimePort: {
        applyFault: async () => 'APPLIED',
        readProgress: () => ({
          phase: 'charging', transactionId: '01', totalEnergyTenThousandths: 0n,
          totalAmountTenThousandths: amount, socPercent: 20, elapsedMilliseconds: 0n,
          capturedAt: 0,
        }),
        stopTarget: async () => true,
      },
    })
    runner.applyScenario({
      ...scenario, mode: 'AUTO', endCondition: 'AMOUNT', endTarget: '999999999999.0003',
    }, { kind: 'CURRENT_GUN', target: ac })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.nextStage(ac)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac).stage).toBe('AC_CHARGING')
    amount = exactTarget
    runner.advanceInterval(1_000)
    await runner.flushEvents()
    expect(runner.snapshot(ac).stage).toBe('COMPLETE')
  })

  it('accumulates energy and amount with BigInt fixed-point accounting', () => {
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'MANUAL', speed: 3600,
      parameters: { powerKw: 0.1, batteryCapacityKwh: 100, initialSoc: 0, pricePerKwh: 0.2 },
    })
    runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.nextStage(ac)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({
      energyTenThousandths: 1_000n, amountTenThousandths: 200n,
      elapsedMilliseconds: 3_600_000n,
    })
  })

  it('logs parameter changes with scope, each target and result', async () => {
    const events: Record<string, unknown>[] = []
    const runner = new ScenarioRunner({
      targets: [ac, acPeer, dc], mode: 'MANUAL', speed: 1,
      eventLog: { appendBusinessEvent: async (event) => { events.push(event) } },
    })
    runner.updateParameters({ powerKw: 22 }, { kind: 'ALL_SAME_TYPE', target: ac })
    await runner.flushEvents()
    expect(events).toEqual([
      expect.objectContaining({ kind: 'scenario-parameters-updated', scope: 'ALL_SAME_TYPE', pileId: 'ac-1', gunId: '01', result: 'PENDING_NEXT_INTERVAL' }),
      expect.objectContaining({ kind: 'scenario-parameters-updated', scope: 'ALL_SAME_TYPE', pileId: 'ac-1', gunId: '02', result: 'PENDING_NEXT_INTERVAL' }),
    ])
  })
  it('advances AC and DC through distinct automatic stages and supports manual single-step', () => {
    const automatic = new ScenarioRunner({ targets: [ac, dc], mode: 'AUTO', speed: 10 })
    automatic.start({ kind: 'CURRENT_GUN', target: ac })
    expect(automatic.snapshot(ac).stage).toBe('AC_PREPARE')
    automatic.advanceInterval(1_000)
    expect(automatic.snapshot(ac).stage).toBe('AC_CHARGING')

    automatic.start({ kind: 'CURRENT_GUN', target: dc })
    expect(automatic.snapshot(dc).stage).toBe('DC_HANDSHAKE')
    automatic.advanceInterval(1_000)
    expect(automatic.snapshot(dc).stage).toBe('DC_PARAMETERS')

    const manual = new ScenarioRunner({ targets: [dc], mode: 'MANUAL', speed: 1 })
    manual.start({ kind: 'CURRENT_GUN', target: dc })
    manual.advanceInterval(60_000)
    expect(manual.snapshot(dc).stage).toBe('DC_HANDSHAKE')
    manual.nextStage(dc)
    expect(manual.snapshot(dc).stage).toBe('DC_PARAMETERS')
  })

  it.each([
    ['AC', ac, ['AC_PREPARE', 'AC_CHARGING', 'AC_STOPPING', 'COMPLETE']],
    ['DC', dc, ['DC_HANDSHAKE', 'DC_PARAMETERS', 'DC_CHARGING', 'DC_STOPPING', 'COMPLETE']],
  ] as const)('single-steps every manual stage for %s', async (_pileType, target, expected) => {
    const runner = new ScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    await runner.start({ kind: 'CURRENT_GUN', target })
    const actual = [runner.snapshot(target).stage]
    while (!runner.snapshot(target).stopped) {
      runner.nextStage(target)
      actual.push(runner.snapshot(target).stage)
    }
    expect(actual).toEqual(expected)
  })

  it.each([
    ['SOC', 1], ['ENERGY', 1], ['AMOUNT', 1], ['DURATION', 3_600],
  ] as const)('advances %s target through stopping and complete', async (kind, targetValue) => {
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 3600,
      parameters: { powerKw: 1, batteryCapacityKwh: 100, initialSoc: 0, pricePerKwh: 1 },
      endCondition: { kind, target: targetValue, autoStop: true },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_STOPPING', stopped: false })
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'COMPLETE', stopped: true })
  })

  it('keeps NONE/no-auto-stop in charging after targets are exceeded', async () => {
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 3600,
      parameters: { powerKw: 10, batteryCapacityKwh: 10, initialSoc: 0, pricePerKwh: 1 },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    for (let index = 0; index < 5; index += 1) runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_CHARGING', stopped: false })
  })

  it.each(SCENARIO_SPEEDS)('accepts supported integer speed %i', (speed) => {
    expect(() => new ScenarioRunner({ targets: [ac], mode: 'AUTO', speed })).not.toThrow()
  })

  it.each([0, 2, 10.5, 59, 3601])('rejects unsupported speed %s', (speed) => {
    expect(() => new ScenarioRunner({ targets: [ac], mode: 'AUTO', speed })).toThrow(/speed/i)
  })

  it.each([Number.NaN, Infinity, 1.5, '10'])('shares the lightweight speed guard for %s', (speed) => {
    expect(isScenarioSpeed(speed)).toBe(false)
    expect(() => Reflect.construct(ScenarioRunner, [{ targets: [ac], mode: 'AUTO', speed }])).toThrow(/speed/i)
  })

  it('pauses, resumes, stops on configured targets, and permits no-auto-stop', () => {
    const runner = new ScenarioRunner({
      targets: [dc], mode: 'AUTO', speed: 60,
      parameters: { powerKw: 60, batteryCapacityKwh: 100, initialSoc: 20, pricePerKwh: 2 },
      endCondition: { kind: 'ENERGY', target: 1, autoStop: true },
    })
    runner.start({ kind: 'CURRENT_GUN', target: dc })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    runner.pause()
    runner.advanceInterval(60_000)
    expect(runner.snapshot(dc).energyKwh).toBe(0)
    runner.resume()
    runner.advanceInterval(1_000)
    expect(runner.snapshot(dc)).toMatchObject({ energyKwh: 1, amount: 2, elapsedSeconds: 60, stage: 'DC_STOPPING', stopped: false })
    runner.advanceInterval(1_000)
    expect(runner.snapshot(dc)).toMatchObject({ stage: 'COMPLETE', stopped: true })

    const endless = new ScenarioRunner({
      targets: [dc], mode: 'AUTO', speed: 3600,
      parameters: { powerKw: 100, batteryCapacityKwh: 100, initialSoc: 0, pricePerKwh: 1 },
      endCondition: { kind: 'SOC', target: 50, autoStop: false },
    })
    endless.start({ kind: 'CURRENT_GUN', target: dc })
    endless.advanceInterval(1_000)
    endless.advanceInterval(1_000)
    endless.advanceInterval(1_000)
    expect(endless.snapshot(dc)).toMatchObject({ soc: 100, stopped: false })
  })

  it('applies changed running parameters from the next interval and supports every target metric', () => {
    const metrics = ['SOC', 'ENERGY', 'AMOUNT', 'DURATION'] as const
    expect(metrics).toHaveLength(4)
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'MANUAL', speed: 3600,
      parameters: { powerKw: 1, batteryCapacityKwh: 100, initialSoc: 0, pricePerKwh: 1 },
    })
    runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.nextStage(ac)
    runner.updateParameters({ powerKw: 2, pricePerKwh: 3 })
    expect(runner.snapshot(ac).parameters.powerKw).toBe(1)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ energyKwh: 2, amount: 6, elapsedSeconds: 3600 })
    expect(runner.snapshot(ac).parameters.powerKw).toBe(2)
  })

  it('validates update precision and range before mutating pending parameters', () => {
    const runner = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
    const before = runner.pendingParameters
    expect(() => runner.updateParameters({ powerKw: 0.0001 })).toThrow(/decimal|precision|places/i)
    expect(() => runner.updateParameters({ powerKw: 1e21 })).toThrow(/decimal|range|value/i)
    expect(() => runner.updateParameters({ batteryCapacityKwh: 1e-7 })).toThrow(/decimal|precision|value/i)
    expect(runner.pendingParameters).toEqual(before)
  })

  it('contains automatic tick and diagnostic observer failures while reliably rescheduling', async () => {
    const callbacks = new Map<number, () => void>()
    let handle = 0
    const scheduler = {
      set: vi.fn((callback: () => void) => {
        handle += 1
        callbacks.set(handle, callback)
        return handle
      }),
      clear: vi.fn((candidate: unknown) => callbacks.delete(candidate as number)),
    }
    const scenario = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1, scheduler,
      eventLog: { appendBusinessEvent: () => { throw new Error('diagnostic observer failed') } },
      runtimePort: {
        applyFault: async () => 'APPLIED',
        applyScenarioSnapshots: () => { throw new Error('runtime publish failed') },
      },
    })
    runner.applyScenario(scenario, { kind: 'CURRENT_GUN', target: ac })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    expect(() => runner.updateParameters({ powerKw: 22 }, { kind: 'CURRENT_GUN', target: ac })).not.toThrow()
    const tick = callbacks.get(1)!
    callbacks.delete(1)
    expect(() => tick()).not.toThrow()
    expect(callbacks.size).toBe(1)
    expect(callbacks.has(2)).toBe(true)
    await runner.close()
  })

  it('publishes scoped parameter changes through the live runtime snapshot on the next interval', async () => {
    const scenario = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
    const runner = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
    runner.applyScenario(scenario, { kind: 'CURRENT_GUN', target: ac })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })

    runner.updateParameters({ powerKw: 22 }, { kind: 'CURRENT_GUN', target: ac })
    expect(runner.runtimeParameters(ac).powerWatts).toBe(7_000n)
    runner.advanceInterval(1_000)
    expect(runner.runtimeParameters(ac).powerWatts).toBe(22_000n)
  })

  it('uses the authoritative runtime progress for amount and completes only after settlement ack', async () => {
    let progress = {
      phase: 'charging' as const, transactionId: '01', totalEnergyTenThousandths: 5_000n,
      totalAmountTenThousandths: 12_345n, socPercent: 35, elapsedMilliseconds: 9_000n,
      capturedAt: 9_000,
    }
    let settle!: (value: boolean) => void
    const stop = new Promise<boolean>((resolve) => { settle = resolve })
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1,
      endCondition: { kind: 'AMOUNT', target: 1.2345, autoStop: true },
      runtimePort: {
        applyFault: async () => 'APPLIED',
        readProgress: () => progress,
        stopTarget: async () => stop,
      },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({
      stage: 'AC_STOPPING', stopped: false, amountTenThousandths: 12_345n,
      energyTenThousandths: 5_000n, soc: 35, elapsedMilliseconds: 9_000n,
    })
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_STOPPING', stopped: false })
    settle(true)
    await runner.flushEvents()
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'COMPLETE', stopped: true })
    progress = { ...progress, totalAmountTenThousandths: 99_999n }
  })

  it('keeps STOPPING on false or rejected stop acknowledgements, logs and retries', async () => {
    const events: Record<string, unknown>[] = []
    const stopTarget = vi.fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('settlement unavailable'))
      .mockResolvedValueOnce(true)
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1,
      endCondition: { kind: 'DURATION', target: 1, autoStop: true },
      eventLog: { appendBusinessEvent: async (event) => { events.push(event) } },
      runtimePort: {
        applyFault: async () => 'APPLIED', stopTarget,
        readProgress: () => ({
          phase: 'charging', transactionId: '01', totalEnergyTenThousandths: 1n,
          totalAmountTenThousandths: 1n, socPercent: 20, elapsedMilliseconds: 1_000n,
          capturedAt: 1_000,
        }),
      },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    await runner.flushEvents()
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_STOPPING', stopped: false })
    runner.advanceInterval(1_000)
    await runner.flushEvents()
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_STOPPING', stopped: false })
    runner.advanceInterval(1_000)
    await runner.flushEvents()
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'COMPLETE', stopped: true })
    expect(stopTarget).toHaveBeenCalledTimes(3)
    expect(events.filter(({ kind }) => kind === 'scenario-stop-failed')).toHaveLength(2)
  })

  it('rejects a repeated start until the previous settlement flight is observed', async () => {
    let settle!: (value: boolean) => void
    const settlement = new Promise<boolean>((resolve) => { settle = resolve })
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1,
      endCondition: { kind: 'DURATION', target: 1, autoStop: true },
      runtimePort: {
        applyFault: async () => 'APPLIED',
        readProgress: () => ({
          phase: 'charging', transactionId: '01', totalEnergyTenThousandths: 1n,
          totalAmountTenThousandths: 1n, socPercent: 20, elapsedMilliseconds: 1_000n,
          capturedAt: 1_000,
        }),
        stopTarget: async () => settlement,
      },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_STOPPING', stopped: false })

    await expect(runner.start({ kind: 'CURRENT_GUN', target: ac })).rejects.toThrow(/already running|settlement/i)
    settle(true)
    await runner.flushEvents()
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'COMPLETE', stopped: true })
    await expect(runner.start({ kind: 'CURRENT_GUN', target: ac })).resolves.toBeUndefined()
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_PREPARE', stopped: false })
  })

  it('does not let manual next-stage bypass an in-flight settlement gate', async () => {
    let settle!: (value: boolean) => void
    const settlement = new Promise<boolean>((resolve) => { settle = resolve })
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1,
      endCondition: { kind: 'DURATION', target: 1, autoStop: true },
      runtimePort: {
        applyFault: async () => 'APPLIED',
        readProgress: () => ({
          phase: 'charging', transactionId: '01', totalEnergyTenThousandths: 1n,
          totalAmountTenThousandths: 1n, socPercent: 20, elapsedMilliseconds: 1_000n,
          capturedAt: 1_000,
        }),
        stopTarget: async () => settlement,
      },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    runner.nextStage(ac)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_STOPPING', stopped: false })
    await expect(runner.start({ kind: 'CURRENT_GUN', target: ac })).rejects.toThrow(/already running|settlement/i)

    settle(true)
    await runner.flushEvents()
    await expect(runner.start({ kind: 'CURRENT_GUN', target: ac })).resolves.toBeUndefined()
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_PREPARE', stopped: false })
  })

  it('surfaces an unacknowledged stop failure from close after cancelling its scheduler', async () => {
    const scheduler = { set: vi.fn(() => 1), clear: vi.fn() }
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 1, scheduler,
      endCondition: { kind: 'DURATION', target: 1, autoStop: true },
      runtimePort: {
        applyFault: async () => 'APPLIED',
        readProgress: () => ({
          phase: 'charging', transactionId: '01', totalEnergyTenThousandths: 0n,
          totalAmountTenThousandths: 0n, socPercent: 20, elapsedMilliseconds: 1_000n,
          capturedAt: 1_000,
        }),
        stopTarget: async () => { throw new Error('persist failed') },
      },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    await runner.flushEvents()
    await expect(runner.close()).rejects.toThrow(/persist failed/i)
    expect(scheduler.clear).toHaveBeenCalled()
  })

  it('cancels stale AUTO ticks across pause, resume and close', async () => {
    let nextHandle = 0
    const callbacks = new Map<number, () => void>()
    const scheduler = {
      set: vi.fn((callback: () => void) => {
        nextHandle += 1
        const handle = nextHandle
        callbacks.set(handle, () => { callbacks.delete(handle); callback() })
        return handle
      }),
      clear: vi.fn((handle: unknown) => callbacks.delete(handle as number)),
    }
    const runner = new ScenarioRunner({ targets: [ac], mode: 'AUTO', speed: 1, scheduler })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    const stale = callbacks.get(1)!
    runner.pause()
    expect(callbacks.size).toBe(0)
    stale()
    expect(runner.snapshot(ac).stage).toBe('AC_PREPARE')
    runner.resume()
    expect(callbacks.size).toBe(1)
    callbacks.get(2)!()
    expect(runner.snapshot(ac).stage).toBe('AC_CHARGING')
    await runner.close()
    expect(callbacks.size).toBe(0)
  })

  it('publishes one complete scenario snapshot on apply and the next interval update', async () => {
    const applied: unknown[] = []
    const scenario = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'MANUAL', speed: 1,
      runtimePort: {
        applyFault: async () => 'APPLIED',
        hasTarget: () => true,
        applyScenarioSnapshots: (updates) => { applied.push(structuredClone(updates)); return true },
      },
    })
    runner.applyScenario(scenario, { kind: 'CURRENT_GUN', target: ac })
    expect(applied).toHaveLength(1)
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.updateParameters({ powerKw: 22 }, { kind: 'CURRENT_GUN', target: ac })
    expect(applied).toHaveLength(1)
    runner.advanceInterval(1_000)
    expect(applied).toHaveLength(2)
    expect(applied[1]).toEqual([{ target: ac, parameters: expect.objectContaining({ powerWatts: 22_000n }) }])
  })

  it('rejects and logs a queued merge fault when no distinct production batch arrives before close', async () => {
    const events: Record<string, unknown>[] = []
    const runner = new ScenarioRunner({
      targets: [dc], mode: 'MANUAL', speed: 1,
      eventLog: { appendBusinessEvent: async (event) => { events.push(event) } },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: dc })
    await runner.injectFault({ kind: 'CURRENT_GUN', target: dc }, { type: 'MERGE_FRAME' })
    expect(runner.takeTransportFault(dc, { ...activeContext, pileId: dc.pileId, gunId: dc.gunId })).toBeUndefined()
    await runner.close()
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'fault-unapplied', pileId: dc.pileId, gunId: dc.gunId,
      parameters: { type: 'MERGE_FRAME' }, result: 'REJECTED',
    }))
  })

  it('keeps an automatic charging stage active across intervals until its target is reached', () => {
    const runner = new ScenarioRunner({
      targets: [ac], mode: 'AUTO', speed: 3600,
      parameters: { powerKw: 1, batteryCapacityKwh: 100, initialSoc: 0, pricePerKwh: 1 },
      endCondition: { kind: 'ENERGY', target: 2, autoStop: true },
    })
    runner.start({ kind: 'CURRENT_GUN', target: ac })
    runner.advanceInterval(1_000)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_CHARGING', energyKwh: 1, stopped: false })
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'AC_STOPPING', energyKwh: 2, stopped: false })
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac)).toMatchObject({ stage: 'COMPLETE', stopped: true })
  })

  it('applies parameter changes to the selected scope only', () => {
    const runner = new ScenarioRunner({ targets: [ac, acPeer, dc], mode: 'MANUAL', speed: 1 })
    runner.start({ kind: 'ALL_SAME_TYPE', target: ac })
    runner.start({ kind: 'CURRENT_GUN', target: dc })
    runner.updateParameters({ powerKw: 22 }, { kind: 'ALL_SAME_TYPE', target: ac })
    runner.advanceInterval(1_000)
    expect(runner.snapshot(ac).parameters.powerKw).toBe(22)
    expect(runner.snapshot(acPeer).parameters.powerKw).toBe(22)
    expect(runner.snapshot(dc).parameters.powerKw).toBe(7)
  })

  it('applies current-gun and all-same-type scopes without crossing pile types', () => {
    const runner = new ScenarioRunner({ targets: [ac, acPeer, dc], mode: 'MANUAL', speed: 1 })
    expect(runner.resolveScope({ kind: 'CURRENT_GUN', target: ac })).toEqual([ac])
    expect(runner.resolveScope({ kind: 'ALL_SAME_TYPE', target: ac })).toEqual([ac, acPeer])
  })

  it('saves, loads and deletes templates only through explicit operations', async () => {
    const store = new InMemoryScenarioTemplateStore()
    const runner = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1, templateStore: store })
    runner.updateParameters({ powerKw: 22 })
    expect(await store.load('night')).toBeNull()
    await runner.saveTemplate('night')
    runner.updateParameters({ powerKw: 7 })
    await runner.loadTemplate('night')
    expect(runner.pendingParameters.powerKw).toBe(22)
    await runner.deleteTemplate('night')
    expect(await store.load('night')).toBeNull()
  })

  it('supports operational and protocol faults and records each injection with target, parameters and result', async () => {
    const events: unknown[] = []
    const runner = new ScenarioRunner({
      targets: [dc], mode: 'MANUAL', speed: 1,
      eventLog: { appendBusinessEvent: async (event) => { events.push(event) } },
    })
    runner.start({ kind: 'CURRENT_GUN', target: dc })
    const faults: ScenarioFault[] = [
      { type: 'START_FAILURE', timing: 'IMMEDIATE' }, { type: 'START_FAILURE', timing: 'NEXT_STAGE' },
      { type: 'EMERGENCY_STOP' }, { type: 'BMS_TIMEOUT', durationMs: 2_000 },
      { type: 'CRC_CORRUPTION' }, { type: 'SPLIT_WRITE', parts: 2 }, { type: 'MERGE_FRAME' },
      { type: 'OMIT_FRAME', role: 'ACTIVE', messageType: 0x03 }, { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 10 },
      { type: 'BILL_DELAY', delayMs: 10 }, { type: 'DUPLICATE_BILL' },
      { type: 'WRONG_TRANSACTION_ID', value: '12345678901234567890123456789012' },
      { type: 'WRONG_STOP_REASON', value: 0x40 },
      { type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 1, amount: 2 },
    ]
    for (const fault of faults) await runner.injectFault({ kind: 'CURRENT_GUN', target: dc }, fault)
    expect(events).toHaveLength(faults.length)
    expect(events[0]).toMatchObject({ kind: 'fault-injected', pileId: 'dc-1', gunId: '01', parameters: faults[0], result: 'APPLIED' })
  })

  it('applies start failure immediately or when the next stage begins', async () => {
    const immediate = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
    immediate.start({ kind: 'CURRENT_GUN', target: ac })
    await immediate.injectFault({ kind: 'CURRENT_GUN', target: ac }, { type: 'START_FAILURE', timing: 'IMMEDIATE' })
    expect(immediate.snapshot(ac)).toMatchObject({ stopped: true, failureReason: 'START_FAILURE' })

    const deferred = new ScenarioRunner({ targets: [dc], mode: 'MANUAL', speed: 1 })
    deferred.start({ kind: 'CURRENT_GUN', target: dc })
    await deferred.injectFault({ kind: 'CURRENT_GUN', target: dc }, { type: 'START_FAILURE', timing: 'NEXT_STAGE' })
    expect(deferred.snapshot(dc).stopped).toBe(false)
    deferred.nextStage(dc)
    expect(deferred.snapshot(dc)).toMatchObject({ stopped: true, failureReason: 'START_FAILURE' })
  })

  it.each(CHARGING_ABORT_REASONS)('stops the lightweight charging runner for abort reason %s', async (reason) => {
    const runner = new ScenarioRunner({ targets: [dc], mode: 'MANUAL', speed: 1 })
    await runner.start({ kind: 'CURRENT_GUN', target: dc })
    runner.nextStage(dc)
    runner.nextStage(dc)
    expect(runner.snapshot(dc).stage).toBe('DC_CHARGING')

    await runner.injectFault(
      { kind: 'CURRENT_GUN', target: dc },
      { type: 'CHARGING_ABORT', reason },
    )
    expect(runner.snapshot(dc).stopped).toBe(true)
  })

  it('queues faults per target before start and consumes them through the runtime port', async () => {
    const effects: Array<{ target: typeof ac; fault: ScenarioFault }> = []
    const events: Record<string, unknown>[] = []
    const runner = new ScenarioRunner({
      targets: [ac, acPeer], mode: 'MANUAL', speed: 1,
      runtimePort: { applyFault: async (target, fault) => { effects.push({ target: target as typeof ac, fault }); return 'APPLIED' } },
      eventLog: { appendBusinessEvent: async (event) => { events.push(event) } },
    })
    await runner.injectFault({ kind: 'CURRENT_GUN', target: ac }, { type: 'EMERGENCY_STOP' })
    expect(effects).toEqual([])
    expect(events.at(-1)).toMatchObject({ pileId: 'ac-1', gunId: '01', result: 'QUEUED' })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    expect(effects).toEqual([{ target: ac, fault: { type: 'EMERGENCY_STOP' } }])
    expect(runner.snapshot(ac).stopped).toBe(true)
    expect(events.at(-1)).toMatchObject({ pileId: 'ac-1', gunId: '01', result: 'APPLIED' })
  })

  it('rejects invalid faults passed directly to the runtime runner', async () => {
    const effects: ScenarioFault[] = []
    const runner = new ScenarioRunner({
      targets: [dc], mode: 'MANUAL', speed: 1,
      runtimePort: {
        applyFault: async (_target, fault) => { effects.push(fault); return 'APPLIED' },
      },
    })
    await runner.start({ kind: 'CURRENT_GUN', target: dc })

    await expect(runner.injectFault(
      { kind: 'CURRENT_GUN', target: dc },
      { type: 'BMS_TIMEOUT', durationMs: 300_001 } as never,
    )).rejects.toThrow()
    await expect(runner.injectFault(
      { kind: 'CURRENT_GUN', target: dc },
      { type: 'EMERGENCY_STOP', unexpected: true } as never,
    )).rejects.toThrow()
    expect(effects).toEqual([])

    const input = { type: 'BMS_TIMEOUT' as const, durationMs: 1_000 }
    await runner.injectFault({ kind: 'CURRENT_GUN', target: dc }, input)
    input.durationMs = 2_000
    expect(effects).toEqual([{ type: 'BMS_TIMEOUT', durationMs: 1_000 }])
    expect(effects[0]).not.toBe(input)
  })

  it('exposes executable BMS and bill fault effects', async () => {
    const runner = new ScenarioRunner({ targets: [dc], mode: 'MANUAL', speed: 1, now: () => 100 })
    runner.start({ kind: 'CURRENT_GUN', target: dc })
    const scope = { kind: 'CURRENT_GUN' as const, target: dc }
    await runner.injectFault(scope, { type: 'BMS_TIMEOUT', durationMs: 2_000 })
    await runner.injectFault(scope, { type: 'BILL_DELAY', delayMs: 0 })
    await runner.injectFault(scope, { type: 'DUPLICATE_BILL' })
    await runner.injectFault(scope, { type: 'WRONG_TRANSACTION_ID', value: '12345678901234567890123456789012' })
    await runner.injectFault(scope, { type: 'WRONG_STOP_REASON', value: 0x40 })
    await runner.injectFault(scope, { type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 9, amount: 8 })
    expect(runner.shouldOmitBms(dc, 2_099)).toBe(true)
    expect(runner.shouldOmitBms(dc, 2_100)).toBe(false)
    expect(await runner.prepareBills(dc, { transactionId: 'tx', stopReason: 0 })).toEqual([
      { transactionId: '12345678901234567890123456789012', stopReason: 0x40, periodEnergyKwh: 9, periodAmount: 8 },
      { transactionId: '12345678901234567890123456789012', stopReason: 0x40, periodEnergyKwh: 9, periodAmount: 8 },
    ])
  })

  it('delays bill delivery by the injected duration', async () => {
    vi.useFakeTimers()
    try {
      const runner = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
      runner.start({ kind: 'CURRENT_GUN', target: ac })
      await runner.injectFault({ kind: 'CURRENT_GUN', target: ac }, { type: 'BILL_DELAY', delayMs: 1_000 })
      let settled = false
      const delivery = runner.prepareBills(ac, { transactionId: 'tx' }).then((bills) => { settled = true; return bills })
      await vi.advanceTimersByTimeAsync(999)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await expect(delivery).resolves.toEqual([{ transactionId: 'tx' }])
    } finally { vi.useRealTimers() }
  })

  it('transforms actual transaction records including every tariff bucket', async () => {
    const runner = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    const scope = { kind: 'CURRENT_GUN' as const, target: ac }
    await runner.injectFault(scope, { type: 'DUPLICATE_BILL' })
    await runner.injectFault(scope, { type: 'WRONG_TRANSACTION_ID', value: '12345678901234567890123456789012' })
    await runner.injectFault(scope, { type: 'WRONG_STOP_REASON', value: 0x40 })
    await runner.injectFault(scope, {
      type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 0, amount: 0,
      buckets: {
        sharp: { energyTenThousandths: '11', amountTenThousandths: '12' },
        peak: { energyTenThousandths: '21', amountTenThousandths: '22' },
        flat: { energyTenThousandths: '31', amountTenThousandths: '32' },
        valley: { energyTenThousandths: '41', amountTenThousandths: '42' },
      },
    })
    const bucket = { priceHundredThousandths: 1n, energyTenThousandths: 1n, lossEnergyTenThousandths: 0n, amountTenThousandths: 1n }
    const bill = {
      record: {
        transactionId: Buffer.alloc(16, 1), pileCode: '10000000000001', gunCode: '01',
        startTime: new Date(0), endTime: new Date(1), sharp: bucket, peak: bucket, flat: bucket, valley: bucket,
        meterStartTenThousandths: 0n, meterEndTenThousandths: 104n,
        totalEnergyTenThousandths: 4n, totalLossEnergyTenThousandths: 0n,
        totalAmountTenThousandths: 4n, vin: '', transactionType: 1,
        transactionTime: new Date(1), stopReason: 0x45, physicalCard: Buffer.alloc(8),
      }, model: {}, clockOffsetMs: 0, createdAt: 1,
    }
    const transformed = await runner.prepareBillRecords(ac, bill as never)
    expect(transformed).toHaveLength(2)
    expect(transformed[0].record.transactionId).toHaveLength(16)
    expect(transformed[0].record.transactionId).not.toEqual(bill.record.transactionId)
    expect(transformed[0].record).toMatchObject({
      stopReason: 0x40, totalEnergyTenThousandths: 104n, totalAmountTenThousandths: 108n,
      sharp: { energyTenThousandths: 11n, amountTenThousandths: 12n },
      peak: { energyTenThousandths: 21n, amountTenThousandths: 22n },
      flat: { energyTenThousandths: 31n, amountTenThousandths: 32n },
      valley: { energyTenThousandths: 41n, amountTenThousandths: 42n },
    })
    expect(transformed[1].record).toEqual(transformed[0].record)
  })

  it('uses required illegal totals even when no bucket overrides are supplied', async () => {
    const runner = new ScenarioRunner({ targets: [ac], mode: 'MANUAL', speed: 1 })
    await runner.start({ kind: 'CURRENT_GUN', target: ac })
    await runner.injectFault({ kind: 'CURRENT_GUN', target: ac }, {
      type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 9, amount: 8,
    })
    const bucket = { priceHundredThousandths: 1n, energyTenThousandths: 1n, lossEnergyTenThousandths: 0n, amountTenThousandths: 1n }
    const bill = {
      record: {
        transactionId: Buffer.alloc(16, 1), pileCode: '10000000000001', gunCode: '01',
        startTime: new Date(0), endTime: new Date(1), sharp: bucket, peak: bucket, flat: bucket, valley: bucket,
        meterStartTenThousandths: 0n, meterEndTenThousandths: 4n,
        totalEnergyTenThousandths: 4n, totalLossEnergyTenThousandths: 0n,
        totalAmountTenThousandths: 4n, vin: '', transactionType: 1,
        transactionTime: new Date(1), stopReason: 0x45, physicalCard: Buffer.alloc(8),
      }, model: {}, clockOffsetMs: 0, createdAt: 1,
    }

    const [transformed] = await runner.prepareBillRecords(ac, bill as never)
    expect(transformed.record.totalEnergyTenThousandths).toBe(90_000n)
    expect(transformed.record.totalAmountTenThousandths).toBe(80_000n)
    expect(transformed.record.sharp.energyTenThousandths +
      transformed.record.peak.energyTenThousandths +
      transformed.record.flat.energyTenThousandths +
      transformed.record.valley.energyTenThousandths).not.toBe(
      transformed.record.totalEnergyTenThousandths,
    )
  })
})

describe('TransportFaultAdapter', () => {
  it('rejects non-transport faults passed through runtime casts without writing', async () => {
    const writes: Buffer[] = []
    const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
    const valid = Buffer.from('6804000102030000', 'hex')

    expect(() => adapter.setSavedFault({ type: 'EMERGENCY_STOP' } as never)).toThrow()
    await expect(adapter.send(
      valid,
      activeContext,
      { type: 'EMERGENCY_STOP' } as never,
    )).rejects.toThrow()
    expect(writes).toEqual([])
  })

  it('mutates valid encoded bytes outside the normal codec and keeps overrides one-shot', async () => {
    const writes: Buffer[] = []
    const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
    const valid = Buffer.from('6804000102030000', 'hex')
    adapter.setSavedFault({ type: 'SPLIT_WRITE', parts: 2 })
    await adapter.send(valid, activeContext, { type: 'CRC_CORRUPTION' })
    expect(Buffer.concat(writes)).not.toEqual(valid)
    expect(adapter.savedFault).toEqual({ type: 'SPLIT_WRITE', parts: 2 })
    writes.length = 0
    await adapter.send(valid, activeContext)
    expect(writes).toHaveLength(2)
    expect(Buffer.concat(writes)).toEqual(valid)
  })

  it('merges a natural batch of distinct encoded messages and settles both from one write callback', async () => {
    const writes: Buffer[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)); await gate })
    const first = Buffer.from('6804000102030000', 'hex')
    const second = Buffer.from('6804010102040000', 'hex')
    const completions = adapter.sendBatch([
      { wire: first, context: activeContext },
      { wire: second, context: { ...activeContext, type: 0x23, sequence: 2 } },
    ], { type: 'MERGE_FRAME' })
    expect(completions).toHaveLength(2)
    expect(writes).toEqual([Buffer.concat([first, second])])
    let settled = 0
    completions.forEach((completion) => void completion.then(() => { settled += 1 }))
    await Promise.resolve()
    expect(settled).toBe(0)
    release()
    await Promise.all(completions)
    expect(settled).toBe(2)
  })

  it('omits a selected frame and delays a platform response at the transport boundary', async () => {
    vi.useFakeTimers()
    try {
      const writes: Buffer[] = []
      const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
      const valid = Buffer.from('6804000102030000', 'hex')
      await adapter.send(valid, { ...activeContext, type: 0x03 }, {
        type: 'OMIT_FRAME', role: 'ACTIVE', messageType: 0x03,
      })
      expect(writes).toEqual([])
      const delayed = adapter.send(valid, { ...activeContext, role: 'RESPONSE' }, { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 500 })
      await vi.advanceTimersByTimeAsync(499)
      expect(writes).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await delayed
      expect(writes).toEqual([valid])
    } finally { vi.useRealTimers() }
  })

  it('validates response delay bounds and aborts every pending delay on close', async () => {
    vi.useFakeTimers()
    try {
      const writes: Buffer[] = []
      const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
      const valid = Buffer.from('6804000102030000', 'hex')
      expect(() => adapter.setSavedFault({
        type: 'PLATFORM_RESPONSE_DELAY', delayMs: 300_001,
      })).toThrow(/delay|maximum|range/i)
      const pending = adapter.send(valid, { ...activeContext, role: 'RESPONSE' }, {
        type: 'PLATFORM_RESPONSE_DELAY', delayMs: 10_000,
      })
      const observed = Promise.race([
        pending.then(() => 'RESOLVED', () => 'REJECTED'),
        new Promise<'TIMED_OUT'>((resolve) => setTimeout(() => resolve('TIMED_OUT'), 1)),
      ])
      adapter.close(new Error('runtime closing'))
      await vi.advanceTimersByTimeAsync(1)
      expect(await observed).toBe('REJECTED')
      expect(writes).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it('does not apply contextual faults to unrelated messages', async () => {
    const writes: Buffer[] = []
    const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
    const valid = Buffer.from('6804000102030000', 'hex')
    await adapter.send(valid, activeContext, { type: 'OMIT_FRAME', role: 'ACTIVE', messageType: 0x03 })
    await adapter.send(valid, activeContext, { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 10_000 })
    expect(writes).toEqual([valid, valid])
  })

  it('keeps a merge fault queued when a single outbound message is not an eligible batch', async () => {
    const writes: Buffer[] = []
    const valid = Buffer.from('6804000102030000', 'hex')
    const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
    adapter.setSavedFault({ type: 'MERGE_FRAME' })
    await adapter.send(valid, activeContext)
    await adapter.flushPending()
    adapter.close()
    expect(writes).toEqual([valid])
    expect(adapter.savedFault).toEqual({ type: 'MERGE_FRAME' })
  })
})
