import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { MessageType, transactionConfirmationCodec } from '../../src/core/protocol/messages'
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
  it('queries a real settled order and delegates eligible manual resend to its runtime', async () => {
    const fixture = await createFixture()
    try {
      const state = await settleZeroEnergyOrder(fixture.runtime)
      await fixture.platform.waitForType(MessageType.TRANSACTION_RECORD)
      const queried = await fixture.app.execute('orderQuery', { orderId })

      expect(queried).toMatchObject({
        ok: true,
        value: {
          orderId,
          status: 'zero-energy',
          modelCode: state.bill.model.modelCode,
          clockOffsetMs: state.bill.clockOffsetMs,
          retryCount: state.automaticAttempts + state.manualAttempts,
        },
      })

      const writesBefore = fixture.platform.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD).length
      const resent = await fixture.app.execute('manualResend', { orderId })

      expect(resent).toMatchObject({ ok: true, value: { accepted: true, status: 'accepted' } })
      await vi.waitFor(() => {
        expect(fixture.platform.frames.filter(({ type }) => type === MessageType.TRANSACTION_RECORD)).toHaveLength(writesBefore + 1)
      })
      expect(fixture.runtime.billRetries.get(orderId)?.manualAttempts).toBe(1)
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
        value: { orderId, status: 'confirmed' },
      })
      await expect(fixture.app.execute('manualResend', { orderId })).resolves.toMatchObject({
        ok: false,
        error: { code: 'ORDER_NOT_RESENDABLE' },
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
})

async function createFixture(): Promise<{
  readonly app: AppService
  readonly composition: DesktopRuntimeComposition
  readonly platform: FakePlatform
  readonly runtime: PileRuntime
  readonly close: () => Promise<void>
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-orders-'))
  const platform = new FakePlatform()
  const port = await platform.listen()
  const repository = new ConfigurationRepository({ dataRoot: root })
  await repository.create({
    pileCode,
    pileType: 'AC',
    ratedPowerKw: '7.000',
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
    disconnectPolicy: 'CONTINUE_LOCAL_CHARGING',
    unpluggedStartPolicy: 'V16_WAIT_60_SECONDS',
    billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES',
    defaultScenarioId: 'normal',
  })
  const composition = new DesktopRuntimeComposition({ dataRoot: root })
  const app = new AppService({ dataRoot: root, operationPorts: composition.operationPorts })
  await composition.batchStart({ pileIds: [pileCode] })
  await platform.waitForConnections(1)
  const internals = composition as unknown as {
    runtimes: Map<string, PileRuntime>
    runners: Map<string, ScenarioRunner>
  }
  const runtime = internals.runtimes.get(pileCode)
  if (!runtime) throw new Error('desktop runtime was not composed')
  const runner = internals.runners.get(pileCode)
  if (!runner) throw new Error('desktop scenario runner was not composed')
  await runner.start({ kind: 'CURRENT_GUN', target: { pileId: pileCode, gunId: gunCode, pileType: 'AC' } })
  return {
    app,
    composition,
    platform,
    runtime,
    close: async () => {
      await composition.close()
      await app.close()
      await platform.close()
    },
  }
}

async function settleZeroEnergyOrder(runtime: PileRuntime) {
  const now = Date.now()
  const gun = runtime.guns.get(gunCode as never)
  if (!gun) throw new Error('desktop gun runtime was not composed')
  await gun.dispatch({ type: 'plugIn', now })
  await gun.dispatch({
    type: 'remoteStart',
    now,
    request: {
      transactionId,
      pileCode: pileCode as never,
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
