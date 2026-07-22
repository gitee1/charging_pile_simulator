import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import {
  billingModelVerifyResponseCodec,
  createGunCode,
  createPileCode,
  MessageType,
  platformStartResponseCodec,
  remoteStartRequestCodec,
  remoteStartResponseCodec,
  remoteStopRequestCodec,
  remoteStopResponseCodec,
  transactionRecordCodec,
  workSettingCodec,
} from '../../src/core/protocol/messages'
import type { PileTransport } from '../../src/main/runtime/pile-runtime'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'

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

class DeferredResponseTransport extends EventEmitter implements PileTransport {
  readonly active: Array<{ sequence: number; type: number; body: Buffer }> = []
  readonly responses: Array<{ sequence: number; type: number; body: Buffer }> = []
  private nextSequence = 0
  private markFirstRemoteResponseStarted!: () => void
  private releaseFirstRemoteResponse!: () => void
  readonly firstRemoteResponseStarted: Promise<void>
  private readonly firstRemoteResponseGate: Promise<void>

  constructor() {
    super()
    this.firstRemoteResponseStarted = new Promise<void>((resolve) => { this.markFirstRemoteResponseStarted = resolve })
    this.firstRemoteResponseGate = new Promise<void>((resolve) => { this.releaseFirstRemoteResponse = resolve })
  }

  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(type: number, body: Buffer): Promise<number> {
    const sequence = this.nextSequence++
    this.active.push({ sequence, type, body: Buffer.from(body) })
    return sequence
  }
  async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
    this.responses.push({ sequence, type, body: Buffer.from(body) })
    if (type === MessageType.REMOTE_START_RESPONSE && sequence === 100) {
      this.markFirstRemoteResponseStarted()
      await this.firstRemoteResponseGate
    }
  }

  release(): void { this.releaseFirstRemoteResponse() }
}

class FixedAuthorizationSequenceTransport extends EventEmitter implements PileTransport {
  readonly active: Array<{ sequence: number; type: number; body: Buffer }> = []
  readonly responses: Array<{ sequence: number; type: number; body: Buffer }> = []
  private nextSequence = 100

  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(type: number, body: Buffer): Promise<number> {
    const sequence = type === MessageType.PILE_START_REQUEST ? 7 : this.nextSequence++
    this.active.push({ sequence, type, body: Buffer.from(body) })
    return sequence
  }
  async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
    this.responses.push({ sequence, type, body: Buffer.from(body) })
  }
}

class CyclingAuthorizationSequenceTransport extends EventEmitter implements PileTransport {
  private authorizationWrites = 0
  private nextOtherSequence = 1_000

  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(type: number): Promise<number> {
    if (type === MessageType.PILE_START_REQUEST) {
      const sequence = this.authorizationWrites % 65
      this.authorizationWrites += 1
      return sequence
    }
    return this.nextOtherSequence++
  }
  async writeResponse(): Promise<void> {}
}

function remoteRequest(byte: number) {
  return remoteStartRequestCodec.encode({
    transactionId: Buffer.alloc(16, byte), pileCode, gunCode,
    logicalCard: `000000000000000${byte}` as never,
    physicalCard: Buffer.alloc(8, byte), balance: 1_000n,
  })
}

describe('start transition runtime', () => {
  it('does not let a conflicting remote response complete an earlier start whose 0x33 is pending', async () => {
    const transport = new DeferredResponseTransport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)

    transport.emit('frame', { sequence: 100, encryption: 0, type: MessageType.REMOTE_START_REQUEST, body: remoteRequest(1) })
    await transport.firstRemoteResponseStarted
    transport.emit('frame', { sequence: 101, encryption: 0, type: MessageType.REMOTE_START_REQUEST, body: remoteRequest(2) })
    await vi.waitFor(() => expect(transport.responses.some(({ sequence }) => sequence === 101)).toBe(true))

    expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('starting')
    transport.release()
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging'))
    await runtime.stop()
  })

  it('linearizes an immediate remote stop after the accepted start response reaches the peer', async () => {
    const transport = new DeferredResponseTransport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)

    transport.emit('frame', {
      sequence: 100, encryption: 0, type: MessageType.REMOTE_START_REQUEST, body: remoteRequest(1),
    })
    await transport.firstRemoteResponseStarted
    expect(remoteStartResponseCodec.decode(transport.responses.find(({ sequence }) => sequence === 100)!.body))
      .toMatchObject({ result: 1, failureReason: 0 })
    transport.emit('frame', {
      sequence: 102, encryption: 0, type: MessageType.REMOTE_STOP_REQUEST,
      body: remoteStopRequestCodec.encode({ pileCode, gunCode }),
    })

    transport.release()
    await vi.waitFor(() => expect(transport.responses.some(({ sequence }) => sequence === 102)).toBe(true))
    const stop = transport.responses.find(({ sequence }) => sequence === 102)!
    expect(remoteStopResponseCodec.decode(stop.body)).toMatchObject({ result: 1, failureReason: 0 })
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('idle'))
    const recordFrame = transport.active.find(({ type }) => type === MessageType.TRANSACTION_RECORD)
    expect(recordFrame).toBeDefined()
    expect(transactionRecordCodec.decode(recordFrame!.body)).toMatchObject({
      pileCode,
      gunCode,
      stopReason: 0x40,
    })
    await runtime.stop()
  })

  it('matches a platform start response to the exact outbound authorization sequence', async () => {
    const transport = new DeferredResponseTransport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)

    await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, 1))
    const firstSequence = transport.active.find(({ type }) => type === MessageType.PILE_START_REQUEST)!.sequence
    transport.emit('frame', {
      sequence: 40, encryption: 0, type: MessageType.WORK_SETTING,
      body: workSettingCodec.encode({ pileCode, permission: 0, powerPercent: 100 }),
    })
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('idle'))
    transport.emit('frame', {
      sequence: 41, encryption: 0, type: MessageType.WORK_SETTING,
      body: workSettingCodec.encode({ pileCode, permission: 1, powerPercent: 100 }),
    })
    await vi.waitFor(() => expect(runtime.platformSettingsSnapshot().workAllowed).toBe(true))

    await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, 2))
    const authorizations = transport.active.filter(({ type }) => type === MessageType.PILE_START_REQUEST)
    const secondSequence = authorizations.at(-1)!.sequence
    transport.emit('frame', {
      sequence: firstSequence, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
      body: platformStartResponseCodec.encode({
        transactionId: Buffer.alloc(16, 1), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, balance: 1_000n, result: 1, failureReason: 1,
      }),
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(runtime.guns.get(gunCode)?.gunState).toMatchObject({ phase: 'waiting-for-auth', startAttempt: undefined })

    transport.emit('frame', {
      sequence: secondSequence, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
      body: platformStartResponseCodec.encode({
        transactionId: Buffer.alloc(16, 2), pileCode, gunCode,
        logicalCard: '0000000000000002' as never, balance: 1_000n, result: 1, failureReason: 1,
      }),
    })
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging'))
    await runtime.stop()
  })

  it('rejects an old-session authorization response and safely reuses its sequence after reconnect', async () => {
    const transport = new FixedAuthorizationSequenceTransport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)
    expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, 1))).toBe(true)

    transport.emit('recovering', new Error('replace connection'))
    transport.emit('online')
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.connected).toBe(true))
    transport.emit('frame', {
      sequence: 7, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
      body: platformStartResponseCodec.encode({
        transactionId: Buffer.alloc(16, 1), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, balance: 1_000n, result: 1, failureReason: 1,
      }),
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(runtime.guns.get(gunCode)?.gunState).toMatchObject({ phase: 'idle', startAttempt: undefined })

    transport.emit('frame', {
      sequence: 8, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, 2))).toBe(true)
    transport.emit('frame', {
      sequence: 7, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
      body: platformStartResponseCodec.encode({
        transactionId: Buffer.alloc(16, 2), pileCode, gunCode,
        logicalCard: '0000000000000002' as never, balance: 1_000n, result: 1, failureReason: 1,
      }),
    })
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging'))
    await runtime.stop()
  })

  it.each(['work-disabled', 'timeout'] as const)(
    'rejects same-session authorization sequence ABA after %s cancellation',
    async (cancellation) => {
      const transport = new FixedAuthorizationSequenceTransport()
      const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport })
      await runtime.start()
      transport.emit('frame', {
        sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
      })
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
      await runtime.plugIn(gunCode)
      expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, 1))).toBe(true)
      const gun = runtime.guns.get(gunCode)!

      if (cancellation === 'work-disabled') {
        transport.emit('frame', {
          sequence: 40, encryption: 0, type: MessageType.WORK_SETTING,
          body: workSettingCodec.encode({ pileCode, permission: 0, powerPercent: 100 }),
        })
        await vi.waitFor(() => expect(gun.gunState.phase).toBe('idle'))
        transport.emit('frame', {
          sequence: 41, encryption: 0, type: MessageType.WORK_SETTING,
          body: workSettingCodec.encode({ pileCode, permission: 1, powerPercent: 100 }),
        })
        await vi.waitFor(() => expect(gun.gunState.workAllowed).toBe(true))
      } else {
        const timer = gun.gunState.timers['auth-deadline']!
        await gun.dispatch({ type: 'timerFired', now: timer.dueAt, ...timer })
        expect(gun.gunState.phase).toBe('idle')
      }

      expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, 2))).toBe(false)
      transport.emit('frame', {
        sequence: 7, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
        body: platformStartResponseCodec.encode({
          transactionId: Buffer.alloc(16, 1), pileCode, gunCode,
          logicalCard: '0000000000000001' as never, balance: 1_000n, result: 1, failureReason: 1,
        }),
      })
      await new Promise((resolve) => setImmediate(resolve))
      expect(gun.gunState).toMatchObject({ phase: 'idle', startAttempt: undefined })
      await runtime.stop()
    },
  )

  it('retains every unexpired authorization sequence through the full ABA window', async () => {
    const transport = new CyclingAuthorizationSequenceTransport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)
    const gun = runtime.guns.get(gunCode)!

    for (let index = 0; index < 65; index += 1) {
      expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, index))).toBe(true)
      expect(await gun.dispatch({
        type: 'cancelAuthorization', now: Date.now(), reason: `retire-${index}`,
      })).toBe(true)
    }

    expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8, 0xff))).toBe(false)
    transport.emit('frame', {
      sequence: 0, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
      body: platformStartResponseCodec.encode({
        transactionId: Buffer.alloc(16, 1), pileCode, gunCode,
        logicalCard: '0000000000000001' as never, balance: 1_000n, result: 1, failureReason: 1,
      }),
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(gun.gunState).toMatchObject({ phase: 'idle', startAttempt: undefined })
    await runtime.stop()
  })

  it.each(['disconnect', 'work-disabled'] as const)(
    'revalidates %s before committing a start whose successful response write was pending',
    async (interruption) => {
      const transport = new DeferredResponseTransport()
      const runtime = new PileRuntime({
        pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
        disconnectPolicy: 'STOP_IMMEDIATELY',
      })
      await runtime.start()
      transport.emit('frame', {
        sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
      })
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
      await runtime.plugIn(gunCode)
      transport.emit('frame', {
        sequence: 100, encryption: 0, type: MessageType.REMOTE_START_REQUEST, body: remoteRequest(1),
      })
      await transport.firstRemoteResponseStarted

      if (interruption === 'disconnect') {
        transport.emit('recovering', new Error('connection lost during 0x33'))
        await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.connected).toBe(false))
      } else {
        transport.emit('frame', {
          sequence: 42, encryption: 0, type: MessageType.WORK_SETTING,
          body: workSettingCodec.encode({ pileCode, permission: 0, powerPercent: 100 }),
        })
        await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.workAllowed).toBe(false))
      }

      transport.release()
      await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('idle'))
      expect(runtime.guns.get(gunCode)?.gunState.startAttempt).toBeUndefined()
      await runtime.stop()
    },
  )

  it('enters charging after plug-in sends the deferred successful remote start response', async () => {
    const transport = new DeferredResponseTransport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))

    transport.emit('frame', {
      sequence: 200, encryption: 0, type: MessageType.REMOTE_START_REQUEST, body: remoteRequest(1),
    })
    await vi.waitFor(() => expect(transport.responses.some(({ sequence }) => sequence === 200)).toBe(true))
    expect(remoteStartResponseCodec.decode(transport.responses.find(({ sequence }) => sequence === 200)!.body))
      .toMatchObject({ result: 0, failureReason: 5 })
    expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('waiting-for-plug')
    await new Promise((resolve) => setImmediate(resolve))

    expect(await runtime.plugIn(gunCode)).toBe(true)
    const deferredSuccess = transport.active.find(({ type }) => type === MessageType.REMOTE_START_RESPONSE)
    expect(remoteStartResponseCodec.decode(deferredSuccess!.body)).toMatchObject({ result: 1, failureReason: 0 })
    expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging')
    await runtime.stop()
  })

  it('starts the billing baseline when charging begins after a delayed successful response', async () => {
    const transport = new DeferredResponseTransport()
    let now = Date.parse('2026-01-01T00:00:00.000Z')
    const requestedAt = now
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport,
      now: () => now, chargingPowerWatts: 10_000n,
    })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)
    transport.emit('frame', {
      sequence: 100, encryption: 0, type: MessageType.REMOTE_START_REQUEST, body: remoteRequest(1),
    })
    await transport.firstRemoteResponseStarted
    expect(runtime.guns.get(gunCode)?.gunState.startAttempt?.createdAt).toBe(requestedAt)

    now += 60_000
    const chargingStartedAt = now
    transport.release()
    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging'))
    expect(runtime.guns.get(gunCode)?.gunState.startAttempt?.createdAt).toBe(requestedAt)
    expect(await runtime.localStop(gunCode)).toBe(true)

    const recordFrame = transport.active.find(({ type }) => type === MessageType.TRANSACTION_RECORD)
    const record = transactionRecordCodec.decode(recordFrame!.body)
    expect(record.startTime.getTime()).toBe(chargingStartedAt)
    expect(record.totalEnergyTenThousandths).toBe(0n)
    await runtime.stop()
  })
})
