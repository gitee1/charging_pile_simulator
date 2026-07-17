import { EventEmitter } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  billingModelVerifyResponseCodec, bmsDemandCodec, createGunCode, createPileCode, MessageType,
  remoteStartRequestCodec, remoteStartResponseCodec,
} from '../../src/core/protocol/messages'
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
  readonly responses: Array<{ sequence: number; type: number; body: Buffer }> = []
  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(type: number, _body: Buffer, _signal?: AbortSignal, fault?: ScenarioFault, context?: TransportWriteContext): Promise<number> {
    this.writes.push({ type, body: Buffer.from(_body), fault, context }); return this.writes.length
  }
  async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
    this.responses.push({ sequence, type, body: Buffer.from(body) })
  }
}

describe('Task11 production runtime integration', () => {
  afterEach(() => vi.useRealTimers())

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
    const runtime = new PileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model, transport,
      billRetryRepository: repository, scenarioController: runner, frameLog: services.sessionLog,
    })
    services.runtimePort.register(runtime)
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
    const runtime = new PileRuntime({
      pileCode, pileType: 'DC', gunCodes: [gunCode], billingModel: model,
      transport, billRetryRepository: repository, scenarioController: runner,
      now: () => base + 10_000,
    })
    services.runtimePort.register(runtime)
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
      await runner.injectFault({ kind: 'CURRENT_GUN', target }, { type: 'WRONG_TRANSACTION_ID', value: 'runtime-wrong-id' })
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
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, scenarioController: runner })
    services.runtimePort.register(runtime)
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
