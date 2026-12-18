import { EventEmitter } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  billingModelVerifyResponseCodec, bmsDemandCodec, bmsHandshakeCodec, bmsParametersCodec,
  createGunCode, createPileCode, MessageType, realtimeDataCodec,
  remoteStartRequestCodec, remoteStartResponseCodec,
} from '../../src/core/protocol/messages'
import type { Scenario } from '../../src/core/domain/models'
import { InMemoryBillRetryRepository } from '../../src/main/persistence/bill-retry-repository'
import { createTask11Services } from '../../src/main/services/task11-service'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'
import type { ScenarioFault, TransportWriteContext } from '../../src/main/runtime/scenario-runner'

const model = {
  modelCode: '0001' as never,
  sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
  peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
  flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
  valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
  lossPercent: 0 as never, periods: Array(48).fill(0) as never,
}

class Transport extends EventEmitter {
  readonly writes: Array<{ type: number; body: Buffer; fault?: ScenarioFault; context?: TransportWriteContext }> = []
  readonly batches: Array<{
    requests: readonly { type: number; body: Buffer; context: TransportWriteContext }[]
    fault?: ScenarioFault
  }> = []
  readonly responses: Array<{ sequence: number; type: number; body: Buffer }> = []
  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(type: number, _body: Buffer, _signal?: AbortSignal, fault?: ScenarioFault, context?: TransportWriteContext): Promise<number> {
    this.writes.push({ type, body: Buffer.from(_body), fault, context }); return this.writes.length
  }
  async writeResponse(
    sequence: number, type: number, body: Buffer, _signal?: AbortSignal, fault?: ScenarioFault,
  ): Promise<void> {
    if (fault?.type === 'OMIT_FRAME') return
    this.responses.push({ sequence, type, body: Buffer.from(body) })
  }
  async writeActiveBatch(
    requests: readonly { type: number; body: Buffer; context: TransportWriteContext }[],
    _signal?: AbortSignal,
    fault?: ScenarioFault,
  ): Promise<readonly number[]> {
    this.batches.push({ requests: requests.map((request) => ({ ...request, body: Buffer.from(request.body) })), fault })
    return requests.map((request) => {
      this.writes.push({ ...request, body: Buffer.from(request.body), fault })
      return this.writes.length
    })
  }
}

describe('Task11 production runtime integration', () => {
  afterEach(() => vi.useRealTimers())

  it('caps requested scenario power from the next billing interval without mutating scenario defaults', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const transport = new Transport()
    const parameters = { powerWatts: 120_000n, speed: 1, initialSoc: 20, targetSoc: 80, batteryCapacityDeciWh: 1_000_000n }
    let now = new Date(2026, 6, 18, 10, 0, 0).getTime()
    const runtime = new PileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model, transport,
      ratedPowerWatts: 120_000n,
      scenarioController: {
        runtimeParameters: () => parameters,
        activeAmountLimit4: () => undefined,
        takeTransportFault: () => undefined,
        shouldOmitBms: () => false,
        prepareBillRecords: async (_target: unknown, bill: unknown) => [bill],
      } as never,
      now: () => now,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    const startedAt = new Date(2026, 6, 18, 10, 0, 0).getTime()
    await gun.dispatch({ type: 'plugIn', now: startedAt })
    await gun.dispatch({ type: 'remoteStart', now: startedAt, request: { transactionId: Buffer.alloc(16, 7), pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
    await gun.dispatch({ type: 'enterCharging', now: startedAt })
    expect(gun.snapshot()).toMatchObject({ requestedPowerWatts: '120000', effectivePowerWatts: '120000' })
    transport.emit('frame', { sequence: 52, encryption: 0, type: MessageType.WORK_SETTING, body: Buffer.concat([Buffer.from(pileCode, 'hex'), Buffer.from([1, 50])]) })
    await vi.waitFor(() => expect(runtime.platformSettingsSnapshot().powerPercent).toBe(50))
    now += 1_000
    gun.realtimeMessage()
    expect(gun.snapshot()).toMatchObject({ requestedPowerWatts: '120000', effectivePowerWatts: '60000' })
    expect(realtimeDataCodec.decode(codecBody(gun.realtimeMessage()))).toMatchObject({ remainingMinutes: 60 })
    expect(gun.dcDemandMessage().body).toMatchObject({ remainingMinutes: 60 })
    expect(parameters.powerWatts).toBe(120_000n)
    await runtime.stop()
  })

  it('routes injected gun, BMS, transport and frame-log effects through PileRuntime', async () => {
    vi.useFakeTimers()
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-runtime-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'DC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    runner.applyScenario((await services.scenarioStore.load('dc-normal'))!, { kind: 'CURRENT_GUN', target })
    const transport = new Transport()
    const repository = new InMemoryBillRetryRepository()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model, transport,
      billRetryRepository: repository, scenarioController: runner,
    })
    try {
      await runtime.start()
      await runner.start({ kind: 'CURRENT_GUN', target })
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, { type: 'EMERGENCY_STOP' })
      expect(runtime.guns.get(gunCode)?.gunState.emergencyStopped).toBe(true)
      await runtime.resetEmergencyStop(gunCode)

      await runner.injectFault({ kind: 'CURRENT_GUN', target }, { type: 'BMS_TIMEOUT', durationMs: 30_000 })
      transport.writes.length = 0
      runtime.guns.get(gunCode)?.setCharging(true)
      runtime.guns.get(gunCode)?.startPeriodic()
      await vi.advanceTimersByTimeAsync(15_000)
      expect(transport.writes.map(({ type }) => type)).toEqual([MessageType.REALTIME_DATA])

      await vi.advanceTimersByTimeAsync(15_000)
      const demand = transport.writes.find(({ type }) => type === MessageType.BMS_DEMAND)
      expect(demand).toBeDefined()
      expect(bmsDemandCodec.decode(demand!.body)).toMatchObject({
        requestedVoltageTenths: 7_500,
        requestedCurrentTenths: 1_600,
      })

      await runner.injectFault({ kind: 'CURRENT_GUN', target }, { type: 'CRC_CORRUPTION' })
      await runtime.guns.get(gunCode)?.sendRealtime()
      expect(transport.writes.at(-1)).toMatchObject({
        type: MessageType.REALTIME_DATA, fault: { type: 'CRC_CORRUPTION' },
        context: { pileId: pileCode, gunId: gunCode, role: 'ACTIVE' },
      })

      transport.emit('protocolFrame', {
        at: 123, direction: 'tx', rawHex: `68${'00'.repeat(58)}`, type: 0x31, sequence: 7,
        crc: 'valid', pileCode, gunCode,
      })
      await vi.waitFor(async () => expect(await services.sessionLog.readLines('frames')).toHaveLength(1))
      expect((await services.sessionLog.readLines('frames'))[0]).toMatchObject({
        timestamp: 123, direction: 'OUT', pileId: pileCode, gunId: gunCode, type: 0x31,
        sensitiveRanges: [
          { offset: 16, length: 8, kind: 'CARD' },
          { offset: 40, length: 17, kind: 'VIN' },
        ],
      })
    } finally {
      await runtime.stop()
      await services.close()
    }
  })

  it('retains an early frame-log failure until stop while completing transport cleanup', async () => {
    class CountingTransport extends Transport {
      stops = 0
      override async stop(): Promise<void> { this.stops += 1 }
    }
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const transport = new CountingTransport()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
      frameLog: { appendFrameEvent: async () => { throw new Error('frame disk write failed') } },
    })
    await runtime.start()
    transport.emit('protocolFrame', {
      at: 123, direction: 'tx', rawHex: `68${'00'.repeat(12)}`, type: 0x13,
      sequence: 7, crc: 'valid', pileCode, gunCode,
    })
    await vi.waitFor(() => expect(runtime.protocolEvents).toContainEqual(expect.objectContaining({
      direction: 'error', detail: expect.stringMatching(/frame-log-failed.*disk write failed/i),
    })))

    await expect(runtime.stop()).rejects.toThrow(/frame disk write failed/i)
    expect(transport.stops).toBe(1)
  })

  it('observes a delayed frame-log rejection that settles during shutdown', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    let transportStopStarted!: () => void
    let releaseTransportStop!: () => void
    const stopStarted = new Promise<void>((resolve) => { transportStopStarted = resolve })
    const transportStop = new Promise<void>((resolve) => { releaseTransportStop = resolve })
    class GatedStopTransport extends Transport {
      override async stop(): Promise<void> { transportStopStarted(); await transportStop }
    }
    const transport = new GatedStopTransport()
    let rejectWrite!: (error: Error) => void
    const blockedWrite = new Promise<void>((_resolve, reject) => { rejectWrite = reject })
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
      frameLog: { appendFrameEvent: () => blockedWrite },
    })
    await runtime.start()
    transport.emit('protocolFrame', {
      at: 123, direction: 'tx', rawHex: `68${'00'.repeat(12)}`, type: 0x13,
      sequence: 7, crc: 'valid', pileCode, gunCode,
    })

    const stopping = runtime.stop()
    await stopStarted
    rejectWrite(new Error('delayed frame disk failure'))
    releaseTransportStop()

    await expect(stopping).rejects.toThrow(/delayed frame disk failure/i)
  })

  it('bounds blocked frame-log writes and reports coalesced drops on shutdown', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const transport = new Transport()
    const releases: Array<() => void> = []
    const acceptedSequences: number[] = []
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
      frameLogQueueLimit: 2,
      frameLog: { appendFrameEvent: (event) => {
        acceptedSequences.push(event.sequence ?? -1)
        return new Promise<void>((resolve) => releases.push(resolve))
      } },
    })
    await runtime.start()
    for (let sequence = 1; sequence <= 10; sequence += 1) {
      transport.emit('protocolFrame', {
        at: sequence, direction: 'tx', rawHex: `68${'00'.repeat(12)}`, type: 0x13,
        sequence, crc: 'valid', pileCode, gunCode,
      })
    }

    expect(acceptedSequences).toEqual([1, 2])
    expect(runtime.frameLogStatus).toEqual({ pending: 2, dropped: 8, failures: 0 })
    expect(runtime.protocolEvents.filter(({ detail }) => detail?.includes('frame-log-dropped'))).toHaveLength(1)
    const stopping = runtime.stop()
    releases.forEach((release) => release())
    await expect(stopping).rejects.toThrow(/dropped 8 frames/i)
    expect(runtime.frameLogStatus.pending).toBe(0)
  })

  it('coalesces repeated frame-log write failures into constant runtime state', async () => {
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const transport = new Transport()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
      frameLogQueueLimit: 1,
      frameLog: { appendFrameEvent: async () => { throw new Error('persistent frame writer failure') } },
    })
    await runtime.start()
    for (let sequence = 1; sequence <= 10; sequence += 1) {
      transport.emit('protocolFrame', {
        at: sequence, direction: 'tx', rawHex: `68${'00'.repeat(12)}`, type: 0x13,
        sequence, crc: 'valid', pileCode, gunCode,
      })
      await vi.waitFor(() => expect(runtime.frameLogStatus.pending).toBe(0))
    }

    expect(runtime.frameLogStatus).toEqual({ pending: 0, dropped: 0, failures: 10 })
    expect(runtime.protocolEvents.filter(({ detail }) => detail?.includes('frame-log-failed'))).toHaveLength(1)
    await expect(runtime.stop()).rejects.toThrow(/failed 10 time/i)
  })

  it('owns pile construction, scenario wiring, registry binding and teardown through the service API', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-service-factory-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const createPileRuntime = (services as unknown as {
      createPileRuntime?: (options: ConstructorParameters<typeof PileRuntime>[0] & { scenarioController: typeof runner }) => PileRuntime
    }).createPileRuntime

    expect(createPileRuntime).toBeTypeOf('function')
    const transport = new Transport()
    const runtime = createPileRuntime!({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport, scenarioController: runner,
    })
    await runtime.start()
    await services.close()
    expect(runtime.guns.get(gunCode)?.snapshot().phase).toBe('idle')
  })

  it('rejects a second runtime with the same pile code without leaking the first runtime', async () => {
    class CountingTransport extends Transport {
      stops = 0
      override async stop(): Promise<void> { this.stops += 1 }
    }
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-duplicate-runtime-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const firstTransport = new CountingTransport()
    const first = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: firstTransport, scenarioController: runner,
    })
    await first.start()

    expect(() => services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new CountingTransport(), scenarioController: runner,
    })).toThrow(/duplicate|already registered|pile code/i)

    await services.close()
    expect(firstTransport.stops).toBe(1)
  })

  it('unregisters a service runtime when its onStarted callback throws', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-start-callback-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), scenarioController: runner,
      onStarted: () => { throw new Error('start callback failed') },
    })
    await expect(runtime.start()).rejects.toThrow(/start callback failed/i)
    expect(services.runtimePort.hasTarget(target)).toBe(false)
    await services.close()
  })

  it('does not let a pending transport start come online or re-register after service close', async () => {
    vi.useFakeTimers()
    let releaseStart!: () => void
    class PendingStartTransport extends Transport {
      online = false
      startSignal?: AbortSignal
      override async start(signal?: AbortSignal): Promise<void> {
        this.startSignal = signal
        await new Promise<void>((resolve) => { releaseStart = resolve })
        this.online = true
      }
      override async stop(): Promise<void> { this.online = false }
    }
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-pending-start-close-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const transport = new PendingStartTransport()
    let startedCallbacks = 0
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
      scenarioController: runner, shutdownTimeoutMs: 100,
      onStarted: () => { startedCallbacks += 1 },
    })
    const starting = runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(releaseStart).toBeTypeOf('function')
    const closing = services.close().then(() => 'RESOLVED', () => 'REJECTED')
    await vi.advanceTimersByTimeAsync(100)
    expect(await closing).toBe('REJECTED')
    expect(transport.startSignal?.aborted).toBe(true)

    releaseStart()
    await expect(starting).rejects.toThrow(/abort|closed|stale|stop/i)
    await vi.advanceTimersByTimeAsync(0)
    expect(startedCallbacks).toBe(0)
    expect(services.runtimePort.hasTarget(target)).toBe(false)
    expect(transport.online).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aggregates transport, frame, repository and onStopped failures while running every cleanup', async () => {
    class FailingStopTransport extends Transport {
      stops = 0
      override async stop(): Promise<void> { this.stops += 1; throw new Error('transport stop failed') }
    }
    class FailingCloseRepository extends InMemoryBillRetryRepository {
      closes = 0
      async close(): Promise<void> { this.closes += 1; throw new Error('repository close failed') }
    }
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const transport = new FailingStopTransport()
    const repository = new FailingCloseRepository()
    let stopped = 0
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
      billRetryRepository: repository,
      frameLog: { appendFrameEvent: async () => { throw new Error('frame log failed') } },
      onStopped: () => { stopped += 1; throw new Error('stop callback failed') },
    })
    await runtime.start()
    transport.emit('protocolFrame', {
      at: 1, direction: 'tx', rawHex: `68${'00'.repeat(12)}`, type: 0x13,
      sequence: 1, crc: 'valid', pileCode, gunCode,
    })
    await vi.waitFor(() => expect(runtime.protocolEvents).toContainEqual(expect.objectContaining({
      detail: expect.stringMatching(/frame-log-failed/i),
    })))

    let failure: unknown
    try { await runtime.stop() } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(AggregateError)
    const messages = (failure as AggregateError).errors.map((error) => String(error)).join('\n')
    expect(messages).toMatch(/transport stop failed/i)
    expect(messages).toMatch(/frame log failed/i)
    expect(messages).toMatch(/repository close failed/i)
    expect(messages).toMatch(/stop callback failed/i)
    expect(transport.stops).toBe(1)
    expect(repository.closes).toBe(1)
    expect(stopped).toBe(1)
  })

  it('rejects an atomic runtime snapshot batch containing an unregistered target', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-unregistered-target-'))
    const services = await createTask11Services({ dataRoot: root })
    const target = {
      pileId: createPileCode('10000000000001'), gunId: createGunCode('01'), pileType: 'AC' as const,
    }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    runner.applyScenario((await services.scenarioStore.load('ac-normal'))!, { kind: 'CURRENT_GUN', target })
    try {
      expect(services.runtimePort.hasTarget(target)).toBe(false)
      expect(services.runtimePort.applyScenarioSnapshots([{
        target, parameters: runner.runtimeParameters(target),
      }])).toBe(false)
    } finally { await services.close() }
  })

  it.each(['false', 'reject'] as const)(
    'keeps two service-owned runtimes unchanged when the second preflight returns %s',
    async (failure) => {
      vi.useFakeTimers()
      const base = Date.UTC(2026, 0, 1)
      vi.setSystemTime(base)
      const root = await mkdtemp(path.join(tmpdir(), `ykc-task11-atomic-${failure}-`))
      const services = await createTask11Services({ dataRoot: root })
      const gunCode = createGunCode('01')
      const targets = [
        { pileId: createPileCode('10000000000001'), gunId: gunCode, pileType: 'AC' as const },
        { pileId: createPileCode('10000000000002'), gunId: gunCode, pileType: 'AC' as const },
      ]
      const runner = services.createScenarioRunner({ targets, mode: 'MANUAL', speed: 1 })
      const transports = [new Transport(), new Transport()]
      const runtimes = targets.map((target, index) => services.createPileRuntime({
        pileCode: target.pileId, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
        transport: transports[index], scenarioController: runner, now: () => Date.now(),
      }))
      const baseline = (await services.scenarioStore.load('ac-normal'))!
      const current = {
        ...baseline, mode: 'MANUAL' as const, voltageV: '610.0', initialSoc: 31,
        realtimeReportIntervalSeconds: 10,
      }
      runner.applyScenario(current, { kind: 'ALL_SAME_TYPE', target: targets[0] })
      await runner.start({ kind: 'ALL_SAME_TYPE', target: targets[0] })
      try {
        await Promise.all(runtimes.map((runtime) => runtime.start()))
        for (const [index, runtime] of runtimes.entries()) {
          const gun = runtime.guns.get(gunCode)!
          await gun.dispatch({ type: 'plugIn', now: base })
          await gun.dispatch({ type: 'remoteStart', now: base, request: {
            transactionId: Buffer.alloc(16, index + 1), pileCode: targets[index].pileId, gunCode,
            logicalCard: `000000000000000${index + 1}` as never,
            physicalCard: Buffer.alloc(8), balance: 1_000_000n,
          } })
          await gun.dispatch({ type: 'enterCharging', now: base })
        }

        const preflight = vi.spyOn(runtimes[1], 'canApplyScenarioSnapshots')
        if (failure === 'false') preflight.mockReturnValue(false)
        else preflight.mockImplementation(() => { throw new Error('second preflight rejected') })
        const pending = {
          ...current, voltageV: '720.0', initialSoc: 55, realtimeReportIntervalSeconds: 2,
        }
        runner.applyScenario(pending, { kind: 'ALL_SAME_TYPE', target: targets[0] })
        for (const [index, runtime] of runtimes.entries()) {
          expect(realtimeDataCodec.decode(codecBody(runtime.guns.get(gunCode)!.realtimeMessage())))
            .toMatchObject({ outputVoltageTenths: 6_100 })
          expect(runner.runtimeParameters(targets[index]).voltageTenths).toBe(6_100n)
          expect(runner.scenarioFor(targets[index])?.initialSoc).toBe(55)
        }

        if (failure === 'false') runner.advanceInterval(1_000)
        else expect(() => runner.advanceInterval(1_000)).toThrow(/second preflight rejected/)
        for (const [index, runtime] of runtimes.entries()) {
          expect(realtimeDataCodec.decode(codecBody(runtime.guns.get(gunCode)!.realtimeMessage())))
            .toMatchObject({ outputVoltageTenths: 6_100 })
          expect(runner.runtimeParameters(targets[index]).voltageTenths).toBe(6_100n)
          expect(runner.snapshot(targets[index]).parameters.initialSoc).toBe(31)
          transports[index].writes.length = 0
        }
        await vi.advanceTimersByTimeAsync(2_000)
        for (const transport of transports) {
          expect(transport.writes.filter(({ type }) => type === MessageType.REALTIME_DATA)).toHaveLength(0)
        }

        for (const [index, runtime] of runtimes.entries()) {
          const gun = runtime.guns.get(gunCode)!
          await gun.dispatch({ type: 'localStop', now: base + 2_000 })
          await gun.dispatch({ type: 'remoteStart', now: base + 2_001, request: {
            transactionId: Buffer.alloc(16, index + 3), pileCode: targets[index].pileId, gunCode,
            logicalCard: `000000000000001${index + 1}` as never,
            physicalCard: Buffer.alloc(8), balance: 1_000_000n,
          } })
          expect(gun.gunState.initialSocPercent).toBe(31)
        }
      } finally { await services.close() }
    },
  )

  it('automatically stops and settles a real charging gun when the live duration target is reached', async () => {
    vi.useFakeTimers()
    const base = Date.UTC(2026, 0, 1)
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-auto-stop-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'AUTO', speed: 1 })
    const scenario = (await services.scenarioStore.load('ac-normal'))!
    runner.applyScenario({
      ...scenario, mode: 'AUTO', endCondition: 'DURATION', endTarget: '1',
      realtimeReportIntervalSeconds: 300,
    }, { kind: 'CURRENT_GUN', target })
    const repository = new InMemoryBillRetryRepository()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), billRetryRepository: repository,
      scenarioController: runner, now: () => Date.now(),
    })
    try {
      await runtime.start()
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base + 1 })
      await gun.dispatch({ type: 'remoteStart', now: base + 2, request: {
        transactionId: Buffer.alloc(16, 7), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base + 3 })
      await runner.start({ kind: 'CURRENT_GUN', target })
      await vi.advanceTimersByTimeAsync(4_000)

      expect(runner.snapshot(target)).toMatchObject({ stage: 'COMPLETE', stopped: true })
      expect(gun.gunState.phase).toBe('idle')
      expect(repository.list()).toHaveLength(1)
      expect(repository.list()[0]?.bill.record.stopReason).toBe(0x44)
    } finally { await services.close() }
  })

  it('uses speed-scaled billing time for a real duration target and final bill totals', async () => {
    vi.useFakeTimers()
    const base = Date.UTC(2026, 0, 1)
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-scaled-duration-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'AUTO', speed: 3600 })
    const scenario = (await services.scenarioStore.load('ac-normal'))!
    runner.applyScenario({
      ...scenario, mode: 'AUTO', speed: 3600, powerKw: '1',
      endCondition: 'DURATION', endTarget: '3600', realtimeReportIntervalSeconds: 300,
    }, { kind: 'CURRENT_GUN', target })
    const repository = new InMemoryBillRetryRepository()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), billRetryRepository: repository,
      scenarioController: runner, now: () => Date.now(),
    })
    try {
      await runtime.start()
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base })
      await gun.dispatch({ type: 'remoteStart', now: base, request: {
        transactionId: Buffer.alloc(16, 0x44), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base })
      await runner.start({ kind: 'CURRENT_GUN', target })
      runner.nextStage(target)
      await vi.advanceTimersByTimeAsync(1_000)
      await runner.flushEvents()

      const snapshot = runner.snapshot(target)
      const bill = repository.list()[0]!.bill.record
      expect(snapshot).toMatchObject({ stage: 'COMPLETE', stopped: true, elapsedMilliseconds: 3_600_000n })
      expect(snapshot.energyTenThousandths).toBe(bill.totalEnergyTenThousandths)
      expect(snapshot.amountTenThousandths).toBe(bill.totalAmountTenThousandths)
      expect(bill.stopReason).toBe(0x44)
    } finally { await services.close() }
  })

  it('keeps STOPPING across a rejected first bill write and false retries until delivery succeeds', async () => {
    vi.useFakeTimers()
    const base = Date.UTC(2026, 0, 1)
    vi.setSystemTime(base)
    class FailFirstBillTransport extends Transport {
      failed = false
      override async writeActive(
        type: number, body: Buffer, signal?: AbortSignal, fault?: ScenarioFault, context?: TransportWriteContext,
      ): Promise<number> {
        if (type === MessageType.TRANSACTION_RECORD && !this.failed) {
          this.failed = true
          throw new Error('first bill write rejected')
        }
        return super.writeActive(type, body, signal, fault, context)
      }
    }
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-stop-retry-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'AUTO', speed: 1 })
    const scenario = (await services.scenarioStore.load('ac-normal'))!
    runner.applyScenario({
      ...scenario, mode: 'AUTO', endCondition: 'DURATION', endTarget: '1',
      realtimeReportIntervalSeconds: 300,
    }, { kind: 'CURRENT_GUN', target })
    const transport = new FailFirstBillTransport()
    const repository = new InMemoryBillRetryRepository()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport, billRetryRepository: repository, scenarioController: runner,
      now: () => Date.now(),
    })
    try {
      await runtime.start()
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base })
      await gun.dispatch({ type: 'remoteStart', now: base, request: {
        transactionId: Buffer.alloc(16, 5), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base })
      await runner.start({ kind: 'CURRENT_GUN', target })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(runner.snapshot(target)).toMatchObject({ stage: 'AC_STOPPING', stopped: false })
      expect(transport.failed).toBe(true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(runner.snapshot(target)).toMatchObject({ stage: 'COMPLETE', stopped: true })
      expect(repository.list()[0]?.firstSentAt).toBeDefined()
      expect((await services.sessionLog.readLines('events')).some(({ kind }) => kind === 'scenario-stop-failed')).toBe(true)
    } finally { await services.close() }
  })

  it('cancels a pending settlement waiter when the gun stops', async () => {
    vi.useFakeTimers()
    class HangingBillTransport extends Transport {
      override async writeActive(
        type: number, body: Buffer, signal?: AbortSignal, fault?: ScenarioFault, context?: TransportWriteContext,
      ): Promise<number> {
        if (type === MessageType.TRANSACTION_RECORD) return new Promise<number>(() => undefined)
        return super.writeActive(type, body, signal, fault, context)
      }
    }
    const base = Date.UTC(2026, 0, 1)
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-cancel-settlement-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    runner.applyScenario((await services.scenarioStore.load('ac-normal'))!, { kind: 'CURRENT_GUN', target })
    await runner.start({ kind: 'CURRENT_GUN', target })
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new HangingBillTransport(), scenarioController: runner, now: () => Date.now(), shutdownTimeoutMs: 100,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now: base })
    await gun.dispatch({ type: 'remoteStart', now: base, request: {
      transactionId: Buffer.alloc(16, 1), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: base })

    const stop = runtime.stopScenarioTarget(gunCode, 'time-target')
    await vi.advanceTimersByTimeAsync(0)
    gun.stop()
    const observed = Promise.race([
      stop.then(() => 'RESOLVED', () => 'REJECTED'),
      new Promise<'TIMED_OUT'>((resolve) => setTimeout(() => resolve('TIMED_OUT'), 1_000)),
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await observed).toBe('REJECTED')
    expect((gun as unknown as { settlementWaiterCount?: number }).settlementWaiterCount).toBe(0)
    const close = services.close().then(() => undefined, () => undefined)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(100)
    await close
  })

  it('closes services within the runtime deadline while an automatic settlement is pending', async () => {
    vi.useFakeTimers()
    class HangingBillTransport extends Transport {
      stops = 0
      override async stop(): Promise<void> { this.stops += 1 }
      override async writeActive(
        type: number, body: Buffer, signal?: AbortSignal, fault?: ScenarioFault, context?: TransportWriteContext,
      ): Promise<number> {
        if (type === MessageType.TRANSACTION_RECORD) return new Promise<number>(() => undefined)
        return super.writeActive(type, body, signal, fault, context)
      }
    }
    const base = Date.UTC(2026, 0, 1)
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-bounded-close-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'AUTO', speed: 1 })
    const scenario = (await services.scenarioStore.load('ac-normal'))!
    runner.applyScenario({
      ...scenario, mode: 'AUTO', endCondition: 'DURATION', endTarget: '1',
      realtimeReportIntervalSeconds: 300,
    }, { kind: 'CURRENT_GUN', target })
    const transport = new HangingBillTransport()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport, scenarioController: runner, now: () => Date.now(), shutdownTimeoutMs: 100,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now: base })
    await gun.dispatch({ type: 'remoteStart', now: base, request: {
      transactionId: Buffer.alloc(16, 1), pileCode, gunCode,
      logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
    } })
    await gun.dispatch({ type: 'enterCharging', now: base })
    await runner.start({ kind: 'CURRENT_GUN', target })
    runner.nextStage(target)
    vi.setSystemTime(base + 1_000)
    runner.advanceInterval(1_000)
    expect(runner.snapshot(target).stage).toBe('AC_STOPPING')

    const close = services.close()
    await vi.advanceTimersByTimeAsync(0)
    const observed = Promise.race([
      close.then(() => 'RESOLVED', () => 'REJECTED'),
      new Promise<'TIMED_OUT'>((resolve) => setTimeout(() => resolve('TIMED_OUT'), 1_000)),
    ])
    await vi.advanceTimersByTimeAsync(100)
    expect(await observed).toBe('REJECTED')
    expect(transport.stops).toBe(1)
    expect(gun.settlementWaiterCount).toBe(0)
  })

  it('bounds a transport stop that ignores abort while still running later cleanup', async () => {
    vi.useFakeTimers()
    class HangingStopTransport extends Transport {
      stopSignal?: AbortSignal
      override stop(signal?: AbortSignal): Promise<void> {
        this.stopSignal = signal
        return new Promise<void>(() => undefined)
      }
    }
    class ClosingRepository extends InMemoryBillRetryRepository {
      closes = 0
      async close(): Promise<void> { this.closes += 1 }
    }
    const transport = new HangingStopTransport()
    const repository = new ClosingRepository()
    let stopped = 0
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'), pileType: 'AC', gunCodes: [createGunCode('01')],
      billingModel: model, transport, billRetryRepository: repository, shutdownTimeoutMs: 100,
      frameLog: { appendFrameEvent: async () => { throw new Error('known frame failure') } },
      onStopped: () => { stopped += 1 },
    })
    await runtime.start()
    transport.emit('protocolFrame', {
      at: 1, direction: 'tx', rawHex: `68${'00'.repeat(12)}`, type: 0x13,
      sequence: 1, crc: 'valid', pileCode: runtime.options.pileCode, gunCode: runtime.options.gunCodes[0],
    })
    await vi.waitFor(() => expect(runtime.protocolEvents).toContainEqual(expect.objectContaining({
      detail: expect.stringMatching(/known frame failure/i),
    })))
    const observed = Promise.race([
      runtime.stop().then(() => ({ status: 'RESOLVED' as const }), (error) => ({ status: 'REJECTED' as const, error })),
      new Promise<{ status: 'TIMED_OUT' }>((resolve) => setTimeout(() => resolve({ status: 'TIMED_OUT' }), 1_000)),
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    const result = await observed
    expect(result.status).toBe('REJECTED')
    const errors = result.status === 'REJECTED' && result.error instanceof AggregateError
      ? result.error.errors : result.status === 'REJECTED' ? [result.error] : []
    expect(errors.map(String).join('\n')).toMatch(/shutdown timed out.*known frame failure|known frame failure.*shutdown timed out/is)
    expect(transport.stopSignal?.aborted).toBe(true)
    expect(repository.closes).toBe(1)
    expect(stopped).toBe(1)
  })

  it('bounds a repository close that ignores abort', async () => {
    vi.useFakeTimers()
    class HangingCloseRepository extends InMemoryBillRetryRepository {
      closeSignal?: AbortSignal
      close(signal?: AbortSignal): Promise<void> {
        this.closeSignal = signal
        return new Promise<void>(() => undefined)
      }
    }
    const repository = new HangingCloseRepository()
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'), pileType: 'AC', gunCodes: [createGunCode('01')],
      billingModel: model, transport: new Transport(), billRetryRepository: repository, shutdownTimeoutMs: 100,
    })
    await runtime.start()
    const observed = Promise.race([
      runtime.stop().then(() => 'RESOLVED', () => 'REJECTED'),
      new Promise<'TIMED_OUT'>((resolve) => setTimeout(() => resolve('TIMED_OUT'), 1_000)),
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await observed).toBe('REJECTED')
    expect(repository.closeSignal?.aborted).toBe(true)
  })

  it('does not publish a late transport completion after shutdown has timed out', async () => {
    vi.useFakeTimers()
    let release!: () => void
    class LateWriteTransport extends Transport {
      override writeActive(
        type: number, body: Buffer, signal?: AbortSignal, fault?: ScenarioFault, context?: TransportWriteContext,
      ): Promise<number> {
        if (type === MessageType.REALTIME_DATA)
          return new Promise<number>((resolve) => { release = () => resolve(1) })
        return super.writeActive(type, body, signal, fault, context)
      }
    }
    const events: unknown[] = []
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'), pileType: 'AC', gunCodes: [gunCode],
      billingModel: model, transport: new LateWriteTransport(), shutdownTimeoutMs: 100,
      protocolEventSink: { append: (event) => { events.push(event) } },
    })
    await runtime.start()
    const write = runtime.guns.get(gunCode)!.sendRealtime()
    await vi.advanceTimersByTimeAsync(0)
    expect(release).toBeTypeOf('function')
    const stop = Promise.race([
      runtime.stop().then(() => 'RESOLVED', () => 'REJECTED'),
      new Promise<'TIMED_OUT'>((resolve) => setTimeout(() => resolve('TIMED_OUT'), 1_000)),
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await stop).toBe('RESOLVED')
    const writesAtClose = events.length
    release()
    const lateWrite = Promise.race([
      write.then(() => 'RESOLVED', () => 'REJECTED'),
      new Promise<'TIMED_OUT'>((resolve) => setTimeout(() => resolve('TIMED_OUT'), 1_000)),
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await lateWrite).toBe('RESOLVED')
    expect(events).toHaveLength(writesAtClose)
  })

  it('omits the remote-start response while continuing local charging', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-omit-start-response-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    runner.applyScenario((await services.scenarioStore.load('ac-normal'))!, { kind: 'CURRENT_GUN', target })
    const transport = new Transport()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, scenarioController: runner,
    })
    try {
      await runtime.start()
      await runner.start({ kind: 'CURRENT_GUN', target })
      transport.emit('frame', {
        sequence: 1, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
      })
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
      await runtime.guns.get(gunCode)!.dispatch({ type: 'plugIn', now: Date.now() })
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, {
        type: 'OMIT_FRAME', role: 'RESPONSE', messageType: MessageType.REMOTE_START_RESPONSE,
      })
      transport.emit('frame', {
        sequence: 7, encryption: 0, type: MessageType.REMOTE_START_REQUEST,
        body: remoteStartRequestCodec.encode({
          transactionId: Buffer.alloc(16, 3), pileCode, gunCode,
          logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
        }),
      })
      await vi.waitFor(() => expect(runtime.guns.get(gunCode)!.gunState.phase).toBe('charging'))
      expect(transport.responses.some(({ type }) => type === MessageType.REMOTE_START_RESPONSE)).toBe(false)
    } finally {
      await runtime.stop()
      await services.close()
    }
  })

  it.each([
    ['SOC', '30', 0x41, { initialSoc: 20, targetSoc: 30, batteryCapacityKwh: '1', speed: 3600 }],
    ['ENERGY', '1.0000', 0x42, { initialSoc: 20, targetSoc: 80, batteryCapacityKwh: '10', speed: 3600 }],
    ['DURATION', '1', 0x44, { initialSoc: 20, targetSoc: 80, batteryCapacityKwh: '10', speed: 1 }],
  ] as const)('settles a real service-owned runtime for the %s target', async (
    endCondition, endTarget, stopReason, overrides,
  ) => {
    vi.useFakeTimers()
    const base = new Date(2026, 0, 1, 10, 0, 0).getTime()
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), `ykc-task11-${endCondition.toLowerCase()}-`))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'AUTO', speed: overrides.speed })
    const baseline = (await services.scenarioStore.load('ac-normal'))!
    runner.applyScenario({
      ...baseline, mode: 'AUTO', powerKw: '1', realtimeReportIntervalSeconds: 300,
      endCondition, endTarget, ...overrides,
    }, { kind: 'CURRENT_GUN', target })
    const repository = new InMemoryBillRetryRepository()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), billRetryRepository: repository,
      scenarioController: runner, now: () => Date.now(),
    })
    try {
      await runtime.start()
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base })
      await gun.dispatch({ type: 'remoteStart', now: base, request: {
        transactionId: Buffer.alloc(16, stopReason), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base })
      await runner.start({ kind: 'CURRENT_GUN', target })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(runner.snapshot(target)).toMatchObject({ stage: 'COMPLETE', stopped: true })
      expect(repository.list()).toHaveLength(1)
      expect(repository.list()[0]?.bill.record.stopReason).toBe(stopReason)
    } finally { await services.close() }
  })

  it('settles a cross-tariff AMOUNT target even when protocol precision leaves it just below the cap', async () => {
    vi.useFakeTimers()
    const base = new Date(2026, 0, 1, 0, 29, 59).getTime()
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-amount-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'AUTO', speed: 3600 })
    const scenario = (await services.scenarioStore.load('ac-normal'))!
    runner.applyScenario({
      ...scenario, mode: 'AUTO', powerKw: '1', speed: 3600,
      endCondition: 'AMOUNT', endTarget: '20.0000', realtimeReportIntervalSeconds: 300,
    }, { kind: 'CURRENT_GUN', target })
    const crossPeriodModel = {
      ...model,
      sharpElectricityRate: 400_000n as never, sharpServiceRate: 0n as never,
      peakElectricityRate: 1_700_000n as never, peakServiceRate: 0n as never,
      periods: [0, 1, ...Array(46).fill(1)] as never,
    }
    const repository = new InMemoryBillRetryRepository()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: crossPeriodModel,
      transport: new Transport(), billRetryRepository: repository,
      scenarioController: runner, now: () => Date.now(),
    })
    try {
      await runtime.start()
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base })
      await gun.dispatch({ type: 'remoteStart', now: base, request: {
        transactionId: Buffer.alloc(16, 0x43), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base })
      await runner.start({ kind: 'CURRENT_GUN', target })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(runner.snapshot(target)).toMatchObject({ stage: 'COMPLETE', stopped: true })
      const bill = repository.list()[0]!.bill.record
      expect(bill.stopReason).toBe(0x43)
      expect(bill.sharp).toMatchObject({ energyTenThousandths: 10_000n, amountTenThousandths: 40_000n })
      expect(bill.peak).toMatchObject({ energyTenThousandths: 9_411n, amountTenThousandths: 159_995n })
      expect(bill.totalAmountTenThousandths).toBe(199_995n)
      expect(runner.snapshot(target).amountTenThousandths).toBe(bill.totalAmountTenThousandths)
    } finally { await services.close() }
  })

  it('drives DC startup, realtime, BMS values and independent cadences from one live scenario', async () => {
    vi.useFakeTimers()
    const base = Date.UTC(2026, 0, 1)
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-live-scenario-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'DC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const baseline = (await services.scenarioStore.load('dc-normal'))!
    runner.applyScenario({
      ...baseline, powerMode: 'VOLTAGE_CURRENT', powerKw: '12', voltageV: '610.0',
      currentA: '19.0', batteryCapacityKwh: '80', batteryTemperatureCelsius: 41,
      initialSoc: 37, targetSoc: 80, realtimeReportIntervalSeconds: 10,
      bms: {
        ...baseline.bms!, bmsReportIntervalSeconds: 3,
        handshake: { ...baseline.bms!.handshake, manufacturer: 'LIVE', vin: 'LIVESCENARIO00001' },
        parameters: { ...baseline.bms!.parameters, maxChargeCurrentTenths: '321', socTenthsPercent: '370' },
        demand: { requestedVoltageTenths: '6100', requestedCurrentTenths: '190', chargingMode: 2 },
      },
    }, { kind: 'CURRENT_GUN', target })
    await runner.start({ kind: 'CURRENT_GUN', target })
    const transport = new Transport()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model,
      transport, scenarioController: runner, now: () => Date.now(),
    })
    try {
      await runtime.start()
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base + 1 })
      await gun.dispatch({ type: 'remoteStart', now: base + 2, request: {
        transactionId: Buffer.alloc(16, 8), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base + 3 })

      const handshake = transport.writes.find(({ type }) => type === MessageType.BMS_HANDSHAKE)!
      const parameters = transport.writes.find(({ type }) => type === MessageType.BMS_PARAMETERS)!
      expect(bmsHandshakeCodec.decode(handshake.body)).toMatchObject({ manufacturer: 'LIVE', vin: 'LIVESCENARIO00001' })
      expect(bmsParametersCodec.decode(parameters.body)).toMatchObject({ maxChargeCurrentTenths: 321, socTenthsPercent: 370 })
      expect(realtimeDataCodec.decode(codecBody(gun.realtimeMessage()))).toMatchObject({
        outputVoltageTenths: 6_100, outputCurrentTenths: 190, socPercent: 37,
        batteryMaxTemperatureCelsius: 41,
      })
      expect(bmsDemandCodec.decode(codecBody(gun.dcDemandMessage()))).toMatchObject({
        requestedVoltageTenths: 6_100, requestedCurrentTenths: 190, chargingMode: 2,
        chargerOutputVoltageTenths: 6_100, chargerOutputCurrentTenths: 190, socPercent: 37,
      })

      transport.writes.length = 0
      await vi.advanceTimersByTimeAsync(3_000)
      expect(transport.writes.map(({ type }) => type)).toEqual([
        MessageType.BMS_DEMAND, MessageType.BMS_INFORMATION,
      ])
      await vi.advanceTimersByTimeAsync(7_000)
      expect(transport.writes.filter(({ type }) => type === MessageType.REALTIME_DATA)).toHaveLength(1)
    } finally { await services.close() }
  })

  it('atomically applies a scenario created after the pile and defers locked session fields to the next order', async () => {
    vi.useFakeTimers()
    const base = Date.UTC(2026, 0, 1)
    vi.setSystemTime(base)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-dynamic-order-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'DC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const transport = new Transport()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model,
      transport, scenarioController: runner, now: () => Date.now(),
    })
    const baseline = (await services.scenarioStore.load('dc-normal'))!
    const first = {
      ...baseline, mode: 'MANUAL' as const, initialSoc: 31, voltageV: '610.0', currentA: '19.0',
      realtimeReportIntervalSeconds: 10,
      bms: {
        ...baseline.bms!,
        bmsReportIntervalSeconds: 3,
        handshake: { ...baseline.bms!.handshake, manufacturer: 'OLD1', vin: 'OLDSESSION0000001' },
      },
    }
    runner.applyScenario(first, { kind: 'CURRENT_GUN', target })
    await runner.start({ kind: 'CURRENT_GUN', target })
    try {
      await runtime.start()
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base })
      await gun.dispatch({ type: 'remoteStart', now: base, request: {
        transactionId: Buffer.alloc(16, 1), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base })
      expect(bmsHandshakeCodec.decode(transport.writes.find(({ type }) => type === MessageType.BMS_HANDSHAKE)!.body))
        .toMatchObject({ manufacturer: 'OLD1', vin: 'OLDSESSION0000001' })
      expect(realtimeDataCodec.decode(codecBody(gun.realtimeMessage()))).toMatchObject({ socPercent: 31, outputVoltageTenths: 6_100 })

      const next = {
        ...first, speed: 3600, initialSoc: 55, voltageV: '720.0', currentA: '20.0',
        realtimeReportIntervalSeconds: 4,
        bms: {
          ...first.bms,
          bmsReportIntervalSeconds: 2,
          handshake: { ...first.bms.handshake, manufacturer: 'NEW1', vin: 'NEWSESSION0000001' },
        },
      } satisfies Scenario
      runner.applyScenario(next, { kind: 'CURRENT_GUN', target })
      expect(gun.gunState.initialSocPercent).toBe(31)
      expect(realtimeDataCodec.decode(codecBody(gun.realtimeMessage()))).toMatchObject({ socPercent: 31, outputVoltageTenths: 6_100 })
      expect((await services.sessionLog.readLines('events')).some(({ kind }) => kind === 'scenario-next-order-fields-deferred')).toBe(false)

      await vi.advanceTimersByTimeAsync(1_000)
      runner.advanceInterval(1_000)
      expect(realtimeDataCodec.decode(codecBody(gun.realtimeMessage()))).toMatchObject({ outputVoltageTenths: 7_200 })
      expect(runner.snapshot(target).elapsedMilliseconds).toBe(1_000n)
      const committedAt = Date.now()
      await vi.waitFor(async () => expect((await services.sessionLog.readLines('events'))).toContainEqual(expect.objectContaining({
        kind: 'scenario-next-order-fields-deferred', pileId: pileCode, gunId: gunCode,
      })))
      await vi.advanceTimersByTimeAsync(1_000)
      runner.advanceInterval(1_000)
      expect(runner.snapshot(target).elapsedMilliseconds)
        .toBe(1_000n + BigInt(Date.now() - committedAt) * 3_600n)
      transport.writes.length = 0
      await vi.advanceTimersByTimeAsync(2_000)
      expect(transport.writes.map(({ type }) => type)).toEqual([
        MessageType.BMS_DEMAND, MessageType.BMS_INFORMATION,
      ])
      await vi.advanceTimersByTimeAsync(2_000)
      expect(transport.writes.filter(({ type }) => type === MessageType.REALTIME_DATA)).toHaveLength(1)

      await gun.dispatch({ type: 'localStop', now: base + 1_000 })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(gun.gunState.phase).toBe('idle')
      transport.writes.length = 0
      await gun.dispatch({ type: 'remoteStart', now: base + 2_000, request: {
        transactionId: Buffer.alloc(16, 2), pileCode, gunCode,
        logicalCard: '0000000000000002' as never, physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base + 2_000 })
      expect(gun.gunState.initialSocPercent).toBe(55)
      expect(bmsHandshakeCodec.decode(transport.writes.find(({ type }) => type === MessageType.BMS_HANDSHAKE)!.body))
        .toMatchObject({ manufacturer: 'NEW1', vin: 'NEWSESSION0000001' })
    } finally { await services.close() }
  })

  it('merges only a natural distinct DC periodic batch into one transport write operation', async () => {
    vi.useFakeTimers()
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-natural-batch-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'DC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    runner.applyScenario((await services.scenarioStore.load('dc-normal'))!, { kind: 'CURRENT_GUN', target })
    await runner.start({ kind: 'CURRENT_GUN', target })
    const transport = new Transport()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model,
      transport, scenarioController: runner,
    })
    try {
      await runtime.start()
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, { type: 'MERGE_FRAME' })
      const gun = runtime.guns.get(gunCode)!
      gun.stopPeriodic()
      gun.setCharging(true)
      gun.startPeriodic()
      await vi.advanceTimersByTimeAsync(15_000)
      expect(transport.batches).toHaveLength(1)
      expect(transport.batches[0]).toMatchObject({ fault: { type: 'MERGE_FRAME' } })
      expect(transport.batches[0].requests.map(({ type }) => type)).toEqual([
        MessageType.REALTIME_DATA, MessageType.BMS_DEMAND, MessageType.BMS_INFORMATION,
      ])
      expect(new Set(transport.batches[0].requests.map(({ type }) => type)).size).toBe(3)
    } finally { await services.close() }
  })

  it('settles a real charging gun with the injected protocol abort reason', async () => {
    vi.useFakeTimers()
    const base = Date.UTC(2026, 0, 1)
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-abort-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'DC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const repository = new InMemoryBillRetryRepository()
    const transport = new Transport()
    const runtime = services.createPileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model,
      transport, billRetryRepository: repository, scenarioController: runner,
      now: () => base + 10_000,
    })
    try {
      await runtime.start()
      await runner.start({ kind: 'CURRENT_GUN', target })
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: base + 1 })
      await gun.dispatch({ type: 'remoteStart', now: base + 2, request: {
        transactionId: Buffer.alloc(16, 9), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
      } })
      await gun.dispatch({ type: 'enterCharging', now: base + 3 })
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, { type: 'DUPLICATE_BILL' })
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, {
        type: 'WRONG_TRANSACTION_ID', value: '12345678901234567890123456789012',
      })
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, {
        type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 0, amount: 0,
        buckets: { sharp: { energyTenThousandths: '99', amountTenThousandths: '88' } },
      })
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, {
        type: 'CHARGING_ABORT', reason: 'bms-demand-timeout',
      })
      expect(gun.gunState.phase).toBe('idle')
      await vi.waitFor(() => expect(repository.list()[0]?.bill.record.stopReason).toBe(0x5e))
      const persisted = repository.list()[0]!.bill.record
      expect(persisted.transactionId).not.toEqual(Buffer.alloc(16, 9))
      expect(persisted.sharp).toMatchObject({ energyTenThousandths: 99n, amountTenThousandths: 88n })
      expect(transport.writes.filter(({ type }) => type === MessageType.TRANSACTION_RECORD)).toHaveLength(2)
    } finally {
      await runtime.stop()
      await services.close()
    }
  })

  it.each([
    ['unplugged', 5], ['device-fault', 3], ['already-charging', 2], ['number-mismatch', 1],
  ] as const)('returns a real remote-start failure for %s', async (reason, failureReason) => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-task11-start-failure-'))
    const services = await createTask11Services({ dataRoot: root })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const target = { pileId: pileCode, gunId: gunCode, pileType: 'AC' as const }
    const runner = services.createScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
    const transport = new Transport()
    const runtime = services.createPileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, scenarioController: runner })
    try {
      await runtime.start()
      await runner.start({ kind: 'CURRENT_GUN', target })
      transport.emit('frame', {
        sequence: 1, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
      })
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, { type: 'START_FAILURE', timing: 'NEXT_STAGE', reason })
      transport.emit('frame', {
        sequence: 7, encryption: 0, type: MessageType.REMOTE_START_REQUEST,
        body: remoteStartRequestCodec.encode({
          transactionId: Buffer.alloc(16, 2), pileCode, gunCode,
          logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1_000n,
        }),
      })
      await vi.waitFor(() => expect(transport.responses.some(({ type }) => type === MessageType.REMOTE_START_RESPONSE)).toBe(true))
      const response = transport.responses.find(({ type }) => type === MessageType.REMOTE_START_RESPONSE)!
      expect(remoteStartResponseCodec.decode(response.body)).toMatchObject({ result: 0, failureReason })
    } finally { await services.close() }
  })
})

function codecBody(message: { readonly type: number; readonly body: unknown }): Buffer {
  if (message.type === MessageType.REALTIME_DATA) return realtimeDataCodec.encode(message.body as never)
  if (message.type === MessageType.BMS_DEMAND) return bmsDemandCodec.encode(message.body as never)
  throw new Error(`Unsupported test message type ${message.type}`)
}
