import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { MessageType, realtimeDataCodec, transactionConfirmationCodec, transactionRecordCodec } from '../../src/core/protocol/messages'
import { ConfigurationRepository } from '../../src/main/persistence/configuration-repository'
import type { PileRuntime } from '../../src/main/runtime/pile-runtime'
import type { ScenarioRunner } from '../../src/main/runtime/scenario-runner'
import { AppService } from '../../src/main/services/app-service'
import { DesktopRuntimeComposition } from '../../src/main/services/desktop-runtime-composition'
import { FakePlatform } from './fake-platform'

const pileCode = '10000000000001'
const gunCode = '01'
const transactionId = Buffer.alloc(16, 0x31)
const orderId = transactionId.toString('hex')

describe('desktop order operation ports', () => {
  it('lists active and locally settled orders without requiring an exact order id search', async () => {
    const fixture = await createFixture()
    try {
      const attempt = await startActiveOrder(fixture.runtime, pileCode)
      const activeList = await fixture.app.execute('orderList', { pageSize: 100 })

      expect(activeList).toMatchObject({
        ok: true,
        value: {
          total: 1, page: 1, items: [{
            orderId, status: 'active', pileId: pileCode, pileCode, pileName: `测试桩 ${pileCode}`,
            gunCode, gunName: '一号枪', startAt: attempt.snapshot.startTime.getTime(),
            resendDisabledReason: '结算后可补传',
          }],
        },
      })
      if (!activeList.ok) throw new Error('active order query failed')
      expect(activeList.value).toMatchObject({ items: [expect.not.objectContaining({ endAt: expect.anything() })] })

      await fixture.runtime.localStop(gunCode as never)
      await fixture.platform.waitForType(MessageType.TRANSACTION_RECORD)
      await vi.waitFor(() => expect(fixture.runtime.billRetries.get(orderId)).toBeDefined())
      const state = fixture.runtime.billRetries.get(orderId)!
      const record = state.bill.record
      const settledList = await fixture.app.execute('orderList', { pageSize: 100 })
      expect(settledList).toMatchObject({
        ok: true,
        value: {
          total: 1, items: [{
            orderId, pileCode: record.pileCode, gunCode: record.gunCode,
            startAt: record.startTime.getTime(), endAt: record.endTime.getTime(),
            energyKwh: expect.stringMatching(/^\d+\.\d{4}$/), amountYuan: expect.stringMatching(/^\d+\.\d{4}$/),
          }],
        },
      })
      const settledStatus = (settledList as { value?: { items?: { status?: string }[] } }).value?.items?.[0]?.status
      expect(['pending', 'zero-energy']).toContain(settledStatus)
    } finally {
      await fixture.close()
    }
  })

  it('queries a real settled order and delegates eligible manual resend to its runtime', async () => {
    const fixture = await createFixture()
    try {
      await settleZeroEnergyOrder(fixture.runtime)
      await fixture.platform.waitForType(MessageType.TRANSACTION_RECORD)
      await vi.waitFor(() => expect(fixture.runtime.billRetries.get(orderId)?.automaticAttempts).toBe(1))
      const state = fixture.runtime.billRetries.get(orderId)
      if (!state) throw new Error('settled bill disappeared before query')
      const queried = await fixture.app.execute('orderQuery', { orderId })

      expect(queried).toMatchObject({
        ok: true,
        value: {
          orderId,
          status: 'zero-energy',
          modelCode: state.bill.model.modelCode,
          clockOffsetMs: state.bill.clockOffsetMs,
          retryCount: 0,
        },
      })

      const writesBefore = fixture.platform.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD).length
      const resent = await fixture.app.execute('manualResend', { orderId })

      expect(resent).toMatchObject({ ok: true, value: { accepted: true, status: 'accepted' } })
      await vi.waitFor(() => {
        expect(fixture.platform.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD)).toHaveLength(writesBefore + 1)
      })
      expect(fixture.runtime.billRetries.get(orderId)?.manualAttempts).toBe(1)
      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { retryCount: 1 },
      })
    } finally {
      await fixture.close()
    }
  })

  it('rejects confirmed and unknown orders instead of accepting synthetic resends', async () => {
    const fixture = await createFixture()
    try {
      await settleZeroEnergyOrder(fixture.runtime)
      const socket = fixture.platform.socketForPile(pileCode as never)
      fixture.platform.send(socket, 40, MessageType.TRANSACTION_CONFIRMATION, transactionConfirmationCodec.encode({ transactionId, result: 0 }))
      await vi.waitFor(() => expect(fixture.runtime.billRetries.get(orderId)?.status).toBe('confirmed'))

      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { orderId, status: 'confirmed', resendDisabledReason: '平台已确认，无需补传' },
      })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: false,
        error: { code: 'ORDER_NOT_RESENDABLE' },
      })
      await expect(fixture.app.execute('orderList', { resendable: true })).resolves.toMatchObject({
        ok: true, value: { items: [], total: 0 },
      })
      await expect(fixture.app.execute('orderQuery', { orderId: 'missing-order' })).resolves.toMatchObject({
        ok: false,
        error: { code: 'NOT_FOUND' },
      })
      await expect(fixture.app.execute('manualResend', { orderId: 'missing-order' })).resolves.toMatchObject({
        ok: false,
        error: { code: 'NOT_FOUND' },
      })
    } finally {
      await fixture.close()
    }
  })

  it('retains settled orders across stop and restores resend ownership after restart', async () => {
    const fixture = await createFixture()
    try {
      await settleZeroEnergyOrder(fixture.runtime)
      await vi.waitFor(() => expect(fixture.runtime.billRetries.get(orderId)?.automaticAttempts).toBe(1))

      fixture.platform.autoLogin = false
      fixture.platform.drop(fixture.platform.socketForPile(pileCode as never))
      await vi.waitFor(async () => {
        await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
          ok: true, value: { resendDisabledReason: '桩登录平台后可补传' },
        })
      })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: false, error: { code: 'ORDER_NOT_RESENDABLE', message: '桩登录平台后可补传' },
      })

      await fixture.composition.batchStop({ pileIds: [pileCode] })
      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { orderId, status: 'zero-energy', retryCount: 0, resendDisabledReason: '启动桩后可补传' },
      })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: false,
        error: { code: 'ORDER_NOT_RESENDABLE' },
      })

      fixture.platform.autoLogin = true
      await fixture.composition.batchStart({ pileIds: [pileCode] })
      const restarted = fixture.runtimes.get(pileCode)
      if (!restarted) throw new Error('desktop runtime was not restarted')
      await vi.waitFor(() => expect(restarted.billRetries.get(orderId)?.automaticAttempts).toBe(1))
      const writesBefore = fixture.platform.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD).length

      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { accepted: true },
      })
      await vi.waitFor(() => {
        expect(fixture.platform.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD).length).toBeGreaterThan(writesBefore)
      })
    } finally {
      await fixture.close()
    }
  })

  it('keeps charging during a manual network outage when the pile policy allows it', async () => {
    const { runtime, platform, app, runtimes, close } = await createFixture()
    try {
      await startActiveOrder(runtime, pileCode)
      const oldSocket = platform.socketForPile(pileCode as never)
      expect(await app.execute('pileDisconnect', { pileId: pileCode })).toMatchObject({ ok: true })
      expect(runtime.guns.get(gunCode as never)?.gunState).toMatchObject({ connected: false, phase: 'charging' })
      expect(await app.execute('orderQuery', { orderId })).toMatchObject({ ok: true, value: { status: 'active' } })

      expect(await app.execute('pileRecover', { pileId: pileCode })).toMatchObject({ ok: true })
      const resumed = await platform.waitForType(MessageType.REALTIME_DATA, (frame) => frame.socket !== oldSocket)
      expect(realtimeDataCodec.decode(resumed.body)).toMatchObject({ status: 3, transactionId })
      expect(runtimes.get(pileCode)).toBe(runtime)
      expect(platform.frames.some(({ type }) => type === MessageType.TRANSACTION_RECORD)).toBe(false)
    } finally { await close() }
  })

  it('queues the same order for automatic resend when the manual network outage policy stops charging', async () => {
    const { runtime, platform, app, close } = await createFixture([pileCode], 'STOP_IMMEDIATELY')
    try {
      await startActiveOrder(runtime, pileCode)
      const oldSocket = platform.socketForPile(pileCode as never)
      expect(await app.execute('pileDisconnect', { pileId: pileCode })).toMatchObject({ ok: true })
      expect(runtime.guns.get(gunCode as never)?.gunState).toMatchObject({ connected: false, phase: 'idle' })
      expect(runtime.billRetries.get(orderId)).toMatchObject({ automaticAttempts: 0, bill: { record: { stopReason: 0x83 } } })
      expect(platform.frames.some(({ type }) => type === MessageType.TRANSACTION_RECORD)).toBe(false)

      expect(await app.execute('pileRecover', { pileId: pileCode })).toMatchObject({ ok: true })
      const resumed = await platform.waitForType(MessageType.TRANSACTION_RECORD, (frame) => frame.socket !== oldSocket)
      expect(transactionRecordCodec.decode(resumed.body)).toMatchObject({ transactionId, pileCode, gunCode, stopReason: 0x83 })
    } finally { await close() }
  })

  it('turns a DC charging order into a queued outage bill on a pile power cycle', async () => {
    const { runtime, platform, app, close } = await createFixture([pileCode], 'CONTINUE_LOCAL_CHARGING', 'DC')
    try {
      await startActiveOrder(runtime, pileCode)
      const oldSocket = platform.socketForPile(pileCode as never)
      expect(await app.execute('pileRestart', { pileId: pileCode })).toMatchObject({ ok: true })
      const resumed = await platform.waitForType(MessageType.TRANSACTION_RECORD, (frame) => frame.socket !== oldSocket)
      expect(transactionRecordCodec.decode(resumed.body)).toMatchObject({ transactionId, pileCode, gunCode, stopReason: 0x83 })
      expect(await app.execute('orderList', { pileKeyword: pileCode, pageSize: 20 })).toMatchObject({
        ok: true, value: { total: 1, items: [{ orderId, endAt: expect.any(Number) }] },
      })
    } finally { await close() }
  })

  it('recovers the durable settlement instead of an older checkpoint even if a scenario changed the bill ID', async () => {
    const { runtime, platform, app, close } = await createFixture()
    try {
      await startActiveOrder(runtime, pileCode)
      const checkpoints = runtime.options.powerLossCheckpoints!
      expect(await checkpoints.load()).toHaveLength(1)
      // Reproduce an interruption after persisting the final bill but before clearing the meter checkpoint.
      vi.spyOn(checkpoints, 'clear').mockResolvedValue(undefined)
      const rewrittenOrderId = '12345678901234567890123456789012'
      await runtime.options.scenarioController!.injectFault({ kind: 'CURRENT_GUN', target: {
        pileId: pileCode, gunId: gunCode, pileType: 'AC',
      } }, { type: 'WRONG_TRANSACTION_ID', value: rewrittenOrderId })
      await runtime.localStop(gunCode as never)
      await platform.waitForType(MessageType.TRANSACTION_RECORD, ({ body }) =>
        transactionRecordCodec.decode(body).transactionId.toString('hex') === rewrittenOrderId,
      )
      expect(await checkpoints.load()).toHaveLength(1)

      expect(await app.execute('pileRestart', { pileId: pileCode })).toMatchObject({ ok: true })
      expect(await app.execute('orderList', { pageSize: 20 })).toMatchObject({
        ok: true, value: { total: 1, items: [{ orderId: rewrittenOrderId }] },
      })
      expect(await checkpoints.load()).toEqual([])
    } finally { await close() }
  })

  it('retains order ownership when a stopped pile code is changed', async () => {
    const renamedPileCode = '10000000000009'
    const fixture = await createFixture()
    try {
      await settleZeroEnergyOrder(fixture.runtime)
      await vi.waitFor(() => expect(fixture.runtime.billRetries.get(orderId)?.automaticAttempts).toBe(1))
      await fixture.composition.batchStop({ pileIds: [pileCode] })

      await expect(fixture.app.execute('pileUpdate', {
        pileId: pileCode,
        config: { pileCode: renamedPileCode },
      })).resolves.toMatchObject({ ok: true, value: { pileCode: renamedPileCode } })
      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { orderId, status: 'zero-energy', retryCount: 0, pileId: renamedPileCode, pileCode },
      })

      await fixture.composition.batchStart({ pileIds: [renamedPileCode] })
      await expect(fixture.app.execute('manualResend', { orderId, pileId: renamedPileCode })).resolves.toMatchObject({
        ok: true,
        value: { accepted: true },
      })
    } finally {
      await fixture.close()
    }
  })

  it('retains order ownership when configuration import replaces a pile code', async () => {
    const renamedPileCode = '10000000000008'
    const fixture = await createFixture()
    try {
      await settleZeroEnergyOrder(fixture.runtime)
      await vi.waitFor(() => expect(fixture.runtime.billRetries.get(orderId)?.automaticAttempts).toBe(1))
      await fixture.composition.batchStop({ pileIds: [pileCode] })
      const previous = await fixture.configurations.get(pileCode)
      if (!previous) throw new Error('pile configuration disappeared before replacement')

      await fixture.configurations.replaceAll([{ ...previous, pileCode: renamedPileCode }])
      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { orderId, status: 'zero-energy', retryCount: 0 },
      })
      await fixture.composition.batchStart({ pileIds: [renamedPileCode] })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { accepted: true },
      })
    } finally {
      await fixture.close()
    }
  })

  it('rejects an order id owned by more than one pile as ambiguous', async () => {
    const secondPileCode = '10000000000002'
    const fixture = await createFixture([pileCode, secondPileCode])
    try {
      await settleZeroEnergyOrder(fixture.runtimes.get(pileCode)!, pileCode)
      await settleZeroEnergyOrder(fixture.runtimes.get(secondPileCode)!, secondPileCode)

      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: false,
        error: { code: 'AMBIGUOUS_ORDER' },
      })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: false,
        error: { code: 'AMBIGUOUS_ORDER' },
      })
      expect(fixture.runtimes.get(pileCode)?.billRetries.get(orderId)?.manualAttempts).toBe(0)
      expect(fixture.runtimes.get(secondPileCode)?.billRetries.get(orderId)?.manualAttempts).toBe(0)

      await expect(fixture.app.execute('orderQuery', { orderId, pileId: secondPileCode })).resolves.toMatchObject({
        ok: true, value: { orderId, pileId: secondPileCode },
      })
      await expect(fixture.app.execute('manualResend', { orderId, pileId: secondPileCode })).resolves.toMatchObject({ ok: true })
      expect(fixture.runtime.billRetries.get(orderId)?.manualAttempts).toBe(0)
      expect(fixture.runtimes.get(secondPileCode)?.billRetries.get(orderId)?.manualAttempts).toBe(1)
    } finally {
      await fixture.close()
    }
  })

  it('filters all orders before paginating, including simultaneous orders with identical numbers on distinct piles', async () => {
    const otherPileCode = '10000000000002'
    const fixture = await createFixture([pileCode, otherPileCode])
    try {
      const settled = await settleZeroEnergyOrder(fixture.runtime)
      await startActiveOrder(fixture.runtimes.get(otherPileCode)!, otherPileCode)
      await expect(fixture.app.execute('orderList', { pageSize: 1 })).resolves.toMatchObject({
        ok: true, value: { total: 2, page: 1, items: [{ orderId, pileId: otherPileCode, status: 'active' }] },
      })
      await expect(fixture.app.execute('orderList', { pageSize: 1, page: 2 })).resolves.toMatchObject({
        ok: true, value: { total: 2, page: 2, items: [{ orderId, pileId: pileCode, status: 'zero-energy' }] },
      })
      const startAt = settled.bill.record.startTime.getTime()
      const filters = { keyword: orderId.slice(0, 8), pileKeyword: `测试桩 ${pileCode}`, gunKeyword: '1', status: 'zero-energy', resendable: true } as const
      await expect(fixture.app.execute('orderList', { ...filters, pageSize: 1, page: 2, from: startAt, to: startAt })).resolves.toMatchObject({
        ok: true, value: { total: 1, page: 1, items: [{ orderId, pileId: pileCode }] },
      })
      await expect(fixture.app.execute('orderList', { ...filters, from: startAt + 1 })).resolves.toMatchObject({
        ok: true, value: { total: 0, items: [] },
      })
    } finally {
      await fixture.close()
    }
  })

  it('queries a real active transaction and keeps it ineligible for manual resend', async () => {
    const fixture = await createFixture()
    try {
      const attempt = await startActiveOrder(fixture.runtime, pileCode)

      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: true,
        value: {
          orderId,
          status: 'active',
          modelCode: attempt.model.modelCode,
          clockOffsetMs: attempt.clockOffsetMs,
          retryCount: 0,
        },
      })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: false,
        error: { code: 'ORDER_NOT_RESENDABLE' },
      })
    } finally {
      await fixture.close()
    }
  })

  it('maps a rejected platform confirmation to illegal and keeps it eligible for resend', async () => {
    const fixture = await createFixture()
    try {
      await settleZeroEnergyOrder(fixture.runtime)
      const socket = fixture.platform.socketForPile(pileCode as never)
      fixture.platform.send(socket, 41, MessageType.TRANSACTION_CONFIRMATION, transactionConfirmationCodec.encode({ transactionId, result: 1 }))
      await vi.waitFor(() => expect(fixture.runtime.billRetries.get(orderId)?.status).toBe('rejected'))

      await expect(fixture.app.execute('orderQuery', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { orderId, status: 'illegal', retryCount: 0 },
      })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: true,
        value: { accepted: true },
      })
    } finally {
      await fixture.close()
    }
  })

  it('propagates a runtime resend write failure without reporting acceptance', async () => {
    const fixture = await createFixture()
    try {
      await settleZeroEnergyOrder(fixture.runtime)
      vi.spyOn(fixture.runtime, 'manualResendBill').mockRejectedValueOnce(new Error('manual write failed'))

      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: '操作失败，请稍后重试', details: { diagnostic: 'manual write failed' } },
      })
    } finally {
      await fixture.close()
    }
  })
})

async function createFixture(
  pileCodes: readonly string[] = [pileCode],
  disconnectPolicy: 'CONTINUE_LOCAL_CHARGING' | 'STOP_IMMEDIATELY' = 'CONTINUE_LOCAL_CHARGING',
  pileType: 'AC' | 'DC' = 'AC',
): Promise<{
  readonly app: AppService
  readonly composition: DesktopRuntimeComposition
  readonly configurations: ConfigurationRepository
  readonly platform: FakePlatform
  readonly runtime: PileRuntime
  readonly runtimes: Map<string, PileRuntime>
  readonly close: () => Promise<void>
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-orders-'))
  const platform = new FakePlatform()
  const port = await platform.listen()
  const repository = new ConfigurationRepository({ dataRoot: root })
  for (const configuredPileCode of pileCodes) await repository.create({
    pileCode: configuredPileCode,
    displayName: `测试桩 ${configuredPileCode}`,
    gunDisplayNames: { [gunCode]: '一号枪' },
    pileType,
    ratedPowerKw: pileType === 'AC' ? '7.000' : '120.000',
    gunCount: 1,
    protocolVersion: 16,
    programVersion: 'V1.0',
    networkType: 'SIM',
    simNumber: '',
    carrier: 'OTHER',
    host: '127.0.0.1',
    port,
    loginTimeout: 10,
    authTimeout: 30,
    heartbeatInterval: 10,
    idleRealtimeInterval: 300,
    chargingRealtimeInterval: 15,
    bmsInterval: 15,
    reconnectDelays: [1, 2, 5],
    disconnectPolicy,
    unpluggedStartPolicy: 'V16_WAIT_60_SECONDS',
    billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES',
    defaultScenarioId: 'normal',
  })
  const composition = new DesktopRuntimeComposition({ dataRoot: root })
  const app = new AppService({ dataRoot: root, operationPorts: composition.operationPorts })
  await composition.batchStart({ pileIds: [...pileCodes] })
  await platform.waitForConnections(pileCodes.length)
  const internals = composition as unknown as {
    runtimes: Map<string, PileRuntime>
    runners: Map<string, ScenarioRunner>
  }
  const runtime = internals.runtimes.get(pileCodes[0])
  if (!runtime) throw new Error('desktop runtime was not composed')
  for (const configuredPileCode of pileCodes) {
    const runner = internals.runners.get(configuredPileCode)
    if (!runner) throw new Error('desktop scenario runner was not composed')
    await runner.start({ kind: 'CURRENT_GUN', target: { pileId: configuredPileCode, gunId: gunCode, pileType } })
  }
  return {
    app,
    composition,
    configurations: repository,
    platform,
    runtime,
    runtimes: internals.runtimes,
    close: async () => {
      await composition.close()
      await app.close()
      await platform.close()
    },
  }
}

async function startActiveOrder(runtime: PileRuntime, targetPileCode: string) {
  const now = Date.now()
  const gun = runtime.guns.get(gunCode as never)
  if (!gun) throw new Error('desktop gun runtime was not composed')
  await gun.dispatch({ type: 'plugIn', now })
  await gun.dispatch({
    type: 'remoteStart',
    now,
    request: {
      transactionId,
      pileCode: targetPileCode as never,
      gunCode: gunCode as never,
      logicalCard: '0000000000000001' as never,
      physicalCard: Buffer.alloc(8),
      balance: 1n,
    },
  })
  await gun.dispatch({ type: 'enterCharging', now })
  const attempt = gun.gunState.startAttempt
  if (!attempt) throw new Error('active order was not created by the runtime')
  return attempt
}

async function settleZeroEnergyOrder(runtime: PileRuntime, targetPileCode = pileCode) {
  const now = Date.now()
  const gun = runtime.guns.get(gunCode as never)
  if (!gun) throw new Error('desktop gun runtime was not composed')
  await gun.dispatch({ type: 'plugIn', now })
  await gun.dispatch({
    type: 'remoteStart',
    now,
    request: {
      transactionId,
      pileCode: targetPileCode as never,
      gunCode: gunCode as never,
      logicalCard: '0000000000000001' as never,
      physicalCard: Buffer.alloc(8),
      balance: 1n,
    },
  })
  await gun.dispatch({ type: 'startupFailed', now: now + 1, failure: 'device-fault' })
  const state = runtime.billRetries.get(orderId)
  if (!state) throw new Error('settled bill was not persisted by the runtime')
  return state
}
