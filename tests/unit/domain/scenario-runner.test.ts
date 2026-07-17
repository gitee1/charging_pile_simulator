import { Buffer } from 'node:buffer'

import { describe, expect, it, vi } from 'vitest'

import {
  InMemoryScenarioTemplateStore,
  ScenarioRunner,
  TransportFaultAdapter,
  type ScenarioFault,
} from '../../../src/main/runtime/scenario-runner'

const ac = { pileId: 'ac-1', gunId: '01', pileType: 'AC' as const }
const acPeer = { pileId: 'ac-1', gunId: '02', pileType: 'AC' as const }
const dc = { pileId: 'dc-1', gunId: '01', pileType: 'DC' as const }

describe('ScenarioRunner', () => {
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

  it.each([1, 10, 60, 3600])('accepts supported integer speed %i', (speed) => {
    expect(() => new ScenarioRunner({ targets: [ac], mode: 'AUTO', speed })).not.toThrow()
  })

  it.each([0, 2, 10.5, 3601])('rejects unsupported speed %s', (speed) => {
    expect(() => new ScenarioRunner({ targets: [ac], mode: 'AUTO', speed })).toThrow(/speed/i)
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
      { type: 'OMIT_HEARTBEAT' }, { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 10 },
      { type: 'BILL_DELAY', delayMs: 10 }, { type: 'DUPLICATE_BILL' },
      { type: 'WRONG_TRANSACTION_ID', value: 'bad' }, { type: 'WRONG_STOP_REASON', value: 255 },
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

  it('exposes executable BMS and bill fault effects', async () => {
    const runner = new ScenarioRunner({ targets: [dc], mode: 'MANUAL', speed: 1, now: () => 100 })
    runner.start({ kind: 'CURRENT_GUN', target: dc })
    const scope = { kind: 'CURRENT_GUN' as const, target: dc }
    await runner.injectFault(scope, { type: 'BMS_TIMEOUT', durationMs: 2_000 })
    await runner.injectFault(scope, { type: 'BILL_DELAY', delayMs: 0 })
    await runner.injectFault(scope, { type: 'DUPLICATE_BILL' })
    await runner.injectFault(scope, { type: 'WRONG_TRANSACTION_ID', value: 'wrong-tx' })
    await runner.injectFault(scope, { type: 'WRONG_STOP_REASON', value: 255 })
    await runner.injectFault(scope, { type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 9, amount: 8 })
    expect(runner.shouldOmitBms(dc, 2_099)).toBe(true)
    expect(runner.shouldOmitBms(dc, 2_100)).toBe(false)
    expect(await runner.prepareBills(dc, { transactionId: 'tx', stopReason: 0 })).toEqual([
      { transactionId: 'wrong-tx', stopReason: 255, periodEnergyKwh: 9, periodAmount: 8 },
      { transactionId: 'wrong-tx', stopReason: 255, periodEnergyKwh: 9, periodAmount: 8 },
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
})

describe('TransportFaultAdapter', () => {
  it('mutates valid encoded bytes outside the normal codec and keeps overrides one-shot', async () => {
    const writes: Buffer[] = []
    const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
    const valid = Buffer.from('6804000102030000', 'hex')
    adapter.setSavedFault({ type: 'SPLIT_WRITE', parts: 2 })
    await adapter.send(valid, { type: 'CRC_CORRUPTION' })
    expect(Buffer.concat(writes)).not.toEqual(valid)
    expect(adapter.savedFault).toEqual({ type: 'SPLIT_WRITE', parts: 2 })
    writes.length = 0
    await adapter.send(valid)
    expect(writes).toHaveLength(2)
    expect(Buffer.concat(writes)).toEqual(valid)
  })

  it('merges two independently valid codec frames into one transport write', async () => {
    const writes: Buffer[] = []
    const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
    const first = Buffer.from('6804000102030000', 'hex')
    const second = Buffer.from('6804010102040000', 'hex')
    adapter.setSavedFault({ type: 'MERGE_FRAME' })
    await adapter.send(first)
    expect(writes).toEqual([])
    await adapter.send(second)
    expect(writes).toEqual([Buffer.concat([first, second])])
  })

  it('omits a selected heartbeat and delays a platform response at the transport boundary', async () => {
    vi.useFakeTimers()
    try {
      const writes: Buffer[] = []
      const adapter = new TransportFaultAdapter(async (chunk) => { writes.push(Buffer.from(chunk)) })
      const valid = Buffer.from('6804000102030000', 'hex')
      await adapter.send(valid, { type: 'OMIT_HEARTBEAT' })
      expect(writes).toEqual([])
      const delayed = adapter.send(valid, { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 500 })
      await vi.advanceTimersByTimeAsync(499)
      expect(writes).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await delayed
      expect(writes).toEqual([valid])
    } finally { vi.useRealTimers() }
  })
})
