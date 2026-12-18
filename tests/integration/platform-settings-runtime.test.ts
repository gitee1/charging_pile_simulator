import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'
import {
  billingModelSettingCodec, billingModelSettingResponseCodec, billingModelVerifyResponseCodec, createGunCode, createModelCode,
  createPileCode, MessageType, pileBalanceResponseCodec, platformBalanceUpdateCodec,
  platformStartResponseCodec, qrCodeResponseCodec, qrCodeSettingCodec, timeResponseCodec, timeSettingCodec, workResponseCodec, workSettingCodec,
} from '../../src/core/protocol/messages'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'
import { InMemoryBillRetryRepository } from '../../src/main/persistence/bill-retry-repository'
import type { BillRetryState } from '../../src/core/domain/bill-retry'
import type { GunState } from '../../src/core/domain/gun-machine'

const pileCode = createPileCode('10000000000001')
const gunCode = createGunCode('01')
const BASE = new Date(2026, 6, 18, 10, 0, 0).getTime()
const model = { modelCode: createModelCode('0001'), sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never, peakElectricityRate: 1n as never, peakServiceRate: 1n as never, flatElectricityRate: 1n as never, flatServiceRate: 1n as never, valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never, lossPercent: 0 as never, periods: Array(48).fill(0) as never }

class Transport extends EventEmitter {
  responses: Array<{ sequence: number; type: number; body: Buffer }> = []
  failResponses = false
  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async writeActive(): Promise<number> { return 1 }
  async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
    this.responses.push({ sequence, type, body: Buffer.from(body) })
    if (this.failResponses) throw new Error('setting response write failed')
  }
}

describe('platform setting runtime', () => {
  it('decodes all setting frames, checks identity and replies with the request sequence', async () => {
    const transport = new Transport()
    const now = vi.fn(() => BASE)
    const settingChanged = vi.fn()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, now, ratedPowerWatts: 120_000n, onPlatformSettingsChanged: settingChanged })
    await runtime.start()
    const frames = [
      [42, MessageType.PLATFORM_BALANCE_UPDATE, platformBalanceUpdateCodec.encode({ pileCode, gunCode, physicalCard: Buffer.alloc(8, 1), balance: 10n })],
      [52, MessageType.WORK_SETTING, workSettingCodec.encode({ pileCode, permission: 1, powerPercent: 50 })],
      [56, MessageType.TIME_SETTING, timeSettingCodec.encode({ pileCode, time: new Date(BASE + 5_000) })],
      [58, MessageType.BILLING_MODEL_SETTING, billingModelSettingCodec.encode({ ...model, pileCode })],
    ] as const
    for (const [sequence, type, body] of frames) transport.emit('frame', { sequence, encryption: 0, type, body })
    await vi.waitFor(() => expect(transport.responses).toHaveLength(4))
    expect(transport.responses.map(({ sequence, type }) => [sequence, type])).toEqual([[42, 0x41], [52, 0x51], [56, 0x55], [58, 0x57]])
    expect(pileBalanceResponseCodec.decode(transport.responses[0]!.body).result).toBe(0)
    expect(workResponseCodec.decode(transport.responses[1]!.body).result).toBe(0)
    expect(timeResponseCodec.decode(transport.responses[2]!.body).time.getTime()).toBe(BASE + 5_000)
    expect(billingModelSettingResponseCodec.decode(transport.responses[3]!.body).result).toBe(0)
    expect(runtime.platformSettingsSnapshot()).toMatchObject({
      powerPercent: 50, platformClockOffsetMs: 5_000, effectiveClock: BASE + 5_000,
      lastTimeSync: { platformTimeMs: BASE + 5_000, receivedAt: BASE, offsetMs: 5_000 },
    })
    expect(settingChanged).toHaveBeenCalledTimes(4)
    expect(() => JSON.stringify(runtime.platformSettingsSnapshot())).not.toThrow()
    await runtime.stop()
  })

  it('applies pile-wide and per-gun QR codes, then keeps the last good setting after rejected frames', async () => {
    const transport = new Transport()
    const secondGun = createGunCode('02')
    const changed = vi.fn()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode, secondGun], billingModel: model, transport, now: () => BASE, onPlatformSettingsChanged: changed })
    await runtime.start()
    try {
      const prefix = 'https://qr.example.test/?no='
      const setting = { pileCode, prefix, qrType: 0 } as const
      const send = (sequence: number, body: Buffer) => transport.emit('frame', { sequence, encryption: 0, type: 0xf0, body })
      expect(runtime.platformQrCodeForGun(gunCode)).toBeUndefined()
      send(11, qrCodeSettingCodec.encode(setting))
      await vi.waitFor(() => expect(transport.responses).toHaveLength(1))
      expect(runtime.platformQrCodeForGun(gunCode)).toEqual({ link: `${prefix}${pileCode}`, qrType: 0, receivedAt: BASE })
      expect(runtime.platformQrCodeForGun(secondGun)).toEqual(runtime.platformQrCodeForGun(gunCode))

      const perGun = qrCodeSettingCodec.encode({ ...setting, qrType: 1 })
      send(12, perGun)
      send(13, qrCodeSettingCodec.encode({ ...setting, pileCode: createPileCode('10000000000002') }))
      send(14, perGun.subarray(0, -1))
      send(15, qrCodeSettingCodec.encode({ ...setting, prefix: 'ftp://qr.example.test/?no=' }))
      await vi.waitFor(() => expect(transport.responses).toHaveLength(5))
      expect(transport.responses.map(({ sequence, type, body }) => [sequence, type, qrCodeResponseCodec.decode(body)])).toEqual(
        [11, 12, 13, 14, 15].map((sequence, index) => [sequence, 0xf1, { pileCode, result: index < 2 ? 0 : 1 }]),
      )
      expect(runtime.platformQrCodeForGun(gunCode)?.link).toBe(`${prefix}${pileCode}01`)
      expect(runtime.platformQrCodeForGun(secondGun)?.link).toBe(`${prefix}${pileCode}02`)
      expect(runtime.platformQrCodeForGun('03')).toBeUndefined()
      const snapshot = runtime.platformSettingsSnapshot()
      expect(snapshot.qrCode).toEqual({ prefix, qrType: 1, receivedAt: BASE })
      expect(snapshot.history.map(({ frameType, result }) => [frameType, result])).toEqual(
        ['applied', 'applied', 'failure', 'failure', 'failure'].map((result) => [0xf0, result]),
      )
      expect(changed).toHaveBeenCalledTimes(5)
    } finally {
      await runtime.stop()
    }
  })

  it('rejects mismatched identities without changing effective settings', async () => {
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, ratedPowerWatts: 120_000n })
    await runtime.start()
    transport.emit('frame', { sequence: 1, encryption: 0, type: MessageType.WORK_SETTING, body: workSettingCodec.encode({ pileCode: createPileCode('10000000000002'), permission: 0, powerPercent: 30 }) })
    await vi.waitFor(() => expect(transport.responses).toHaveLength(1))
    expect(workResponseCodec.decode(transport.responses[0]!.body).result).toBe(1)
    expect(runtime.platformSettingsSnapshot()).toMatchObject({ workAllowed: true, powerPercent: 100 })
    await runtime.stop()
  })

  it.each([
    [MessageType.PLATFORM_BALANCE_UPDATE, platformBalanceUpdateCodec.encode({ pileCode, gunCode, physicalCard: Buffer.alloc(8, 3), balance: 30n })],
    [MessageType.WORK_SETTING, workSettingCodec.encode({ pileCode, permission: 1, powerPercent: 60 })],
    [MessageType.TIME_SETTING, timeSettingCodec.encode({ pileCode, time: new Date(BASE + 4_000) })],
    [MessageType.BILLING_MODEL_SETTING, billingModelSettingCodec.encode({ ...model, pileCode, modelCode: createModelCode('0002') })],
  ] as const)('does not turn applied setting 0x%s into failure when its response write fails', async (type, body) => {
    const transport = new Transport()
    transport.failResponses = true
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, now: () => BASE })
    await runtime.start()
    transport.emit('frame', { sequence: type, encryption: 0, type, body })
    await vi.waitFor(() => expect(runtime.protocolEvents.some(({ detail }) => detail?.includes('setting response write failed'))).toBe(true))

    expect(transport.responses).toHaveLength(1)
    expect(runtime.platformSettingsSnapshot().history).toHaveLength(1)
    expect(runtime.platformSettingsSnapshot().history[0]).toMatchObject({ frameType: type, result: 'applied' })
    await runtime.stop()
  })

  it.each(['AC', 'DC'] as const)('accepts 30 and 100 percent for %s and keeps local settings pending per active order', async (pileType) => {
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType, gunCodes: [gunCode], billingModel: model, transport, ratedPowerWatts: 120_000n, now: () => BASE })
    await runtime.start()
    for (const powerPercent of [30, 100]) {
      transport.emit('frame', { sequence: powerPercent, encryption: 0, type: MessageType.WORK_SETTING, body: workSettingCodec.encode({ pileCode, permission: 1, powerPercent }) })
      await vi.waitFor(() => expect(runtime.platformSettingsSnapshot().powerPercent).toBe(powerPercent))
    }
    for (const powerPercent of [29, 101]) {
      const responseCount = transport.responses.length
      transport.emit('frame', { sequence: powerPercent, encryption: 0, type: MessageType.WORK_SETTING, body: Buffer.concat([Buffer.from(pileCode, 'hex'), Buffer.from([1, powerPercent])]) })
      await vi.waitFor(() => expect(transport.responses).toHaveLength(responseCount + 1))
      expect(workResponseCodec.decode(transport.responses.at(-1)!.body).result).toBe(1)
      expect(runtime.platformSettingsSnapshot().powerPercent).toBe(100)
    }
    expect(runtime.updateLocalSettings({ ratedPowerWatts: 100_000n, testClockOffsetMs: 2_000 })).toMatchObject({ effective: { ratedPowerWatts: '100000', testClockOffsetMs: 2_000 } })
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now: BASE })
    await gun.dispatch({ type: 'remoteStart', now: BASE, request: { transactionId: Buffer.alloc(16, 1), pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
    runtime.updateLocalSettings({ ratedPowerWatts: 80_000n })
    const local = runtime.updateLocalSettings({ testClockOffsetMs: 3_000 })
    expect(local).toMatchObject({ pending: { ratedPowerWatts: '80000', testClockOffsetMs: 3_000 } })
    expect(() => { (local.effective as { testClockOffsetMs: number }).testClockOffsetMs = 9 }).toThrow()
    expect(gun.gunState.startAttempt).toMatchObject({ clockOffsetMs: 2_000 })
    await runtime.stop()
  })

  it.each([
    ['AC', 'card'], ['AC', 'vin'], ['DC', 'card'], ['DC', 'vin'],
  ] as const)('cancels %s %s authorization when work is disabled and rejects late success', async (pileType, method) => {
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType, gunCodes: [gunCode], billingModel: model, transport, now: () => BASE })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)
    await expect(runtime.beginAuthorization(gunCode, method,
      method === 'card' ? Buffer.alloc(8, 1) : 'SIMULATOR00000001')).resolves.toBe(true)
    const gun = runtime.guns.get(gunCode)!
    expect(gun.gunState).toMatchObject({ phase: 'waiting-for-auth', authAttempt: expect.any(Object) })
    expect(gun.gunState.timers['auth-deadline']).toBeDefined()

    transport.emit('frame', {
      sequence: 52, encryption: 0, type: MessageType.WORK_SETTING,
      body: workSettingCodec.encode({ pileCode, permission: 0, powerPercent: 100 }),
    })
    await vi.waitFor(() => expect(runtime.platformSettingsSnapshot().workAllowed).toBe(false))
    expect(gun.gunState.phase).toBe('idle')
    expect(gun.gunState.authAttempt).toBeUndefined()
    expect(gun.gunState.timers['auth-deadline']).toBeUndefined()
    expect(runtime.protocolEvents).toContainEqual(expect.objectContaining({
      direction: 'error', detail: expect.stringContaining('authorization-cancelled-work-disabled'),
    }))

    transport.emit('frame', {
      sequence: 1, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
      body: platformStartResponseCodec.encode({
        transactionId: Buffer.alloc(16, 4), pileCode, gunCode,
        logicalCard: '0000000000000004' as never, balance: 1_000n, result: 1, failureReason: 0,
      }),
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(gun.gunState.startAttempt).toBeUndefined()
    expect(runtime.billRetries.size).toBe(0)
    await runtime.stop()
  })

  it.each(['card', 'vin'] as const)('enters charging after a successful %s authorization response', async (method) => {
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, now: () => BASE })
    await runtime.start()
    transport.emit('frame', {
      sequence: 6, encryption: 0, type: MessageType.BILLING_MODEL_VERIFY_RESPONSE,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
    await runtime.plugIn(gunCode)
    await expect(runtime.beginAuthorization(gunCode, method,
      method === 'card' ? Buffer.alloc(8, 1) : 'SIMULATOR00000001')).resolves.toBe(true)

    transport.emit('frame', {
      sequence: 1, encryption: 0, type: MessageType.PLATFORM_START_RESPONSE,
      body: platformStartResponseCodec.encode({
        transactionId: Buffer.alloc(16, 4), pileCode, gunCode,
        logicalCard: '0000000000000004' as never, balance: 1_000n, result: 1, failureReason: 1,
      }),
    })

    await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging'))
    expect(await runtime.localStop(gunCode)).toBe(true)
    await runtime.stop()
  })

  it('locks model and combined clock on the active order and applies platform changes to the next order', async () => {
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, now: () => BASE })
    await runtime.start()
    runtime.updateLocalSettings({ testClockOffsetMs: 2_000 })
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now: BASE })
    await gun.dispatch({ type: 'remoteStart', now: BASE, request: { transactionId: Buffer.alloc(16, 1), pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1n } })

    const model2 = { ...model, modelCode: createModelCode('0002') }
    transport.emit('frame', { sequence: 56, encryption: 0, type: MessageType.TIME_SETTING, body: timeSettingCodec.encode({ pileCode, time: new Date(BASE + 5_000) }) })
    transport.emit('frame', { sequence: 58, encryption: 0, type: MessageType.BILLING_MODEL_SETTING, body: billingModelSettingCodec.encode({ ...model2, pileCode }) })
    await vi.waitFor(() => expect(transport.responses.filter(({ sequence }) => [56, 58].includes(sequence))).toHaveLength(2))
    expect(gun.gunState.startAttempt).toMatchObject({ model: { modelCode: '0001' }, clockOffsetMs: 2_000 })

    await gun.dispatch({ type: 'startupFailed', now: BASE + 1, failure: 'device-fault' })
    await gun.dispatch({ type: 'remoteStart', now: BASE + 2, request: { transactionId: Buffer.alloc(16, 2), pileCode, gunCode, logicalCard: '0000000000000002' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
    expect(gun.gunState.startAttempt).toMatchObject({ model: { modelCode: '0002' }, clockOffsetMs: 7_000 })

    await gun.dispatch({ type: 'startupFailed', now: BASE + 3, failure: 'device-fault' })
    transport.emit('frame', { sequence: 52, encryption: 0, type: MessageType.WORK_SETTING, body: workSettingCodec.encode({ pileCode, permission: 0, powerPercent: 100 }) })
    await vi.waitFor(() => expect(runtime.platformSettingsSnapshot().workAllowed).toBe(false))
    await gun.dispatch({ type: 'remoteStart', now: BASE + 4, request: { transactionId: Buffer.alloc(16, 3), pileCode, gunCode, logicalCard: '0000000000000003' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
    expect(gun.gunState.startAttempt).toBeUndefined()
    expect(gun.gunState.phase).toBe('idle')
    await runtime.stop()
  })

  it('defers pile-local settings atomically across two guns until every active attempt settles', async () => {
    const gun02 = createGunCode('02')
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode, gun02], billingModel: model,
      transport: new Transport(), now: () => BASE, ratedPowerWatts: 100_000n,
    })
    await runtime.start()
    runtime.updateLocalSettings({ testClockOffsetMs: 2_000 })
    const first = runtime.guns.get(gunCode)!
    const second = runtime.guns.get(gun02)!
    await first.dispatch({ type: 'plugIn', now: BASE })
    await first.dispatch({ type: 'remoteStart', now: BASE, request: { transactionId: Buffer.alloc(16, 1), pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1n } })

    runtime.updateLocalSettings({ ratedPowerWatts: 80_000n })
    const pending = runtime.updateLocalSettings({ testClockOffsetMs: 3_000 })
    expect(pending).toMatchObject({
      effective: { ratedPowerWatts: '100000', testClockOffsetMs: 2_000 },
      pending: { ratedPowerWatts: '80000', testClockOffsetMs: 3_000 },
    })

    await second.dispatch({ type: 'plugIn', now: BASE })
    await second.dispatch({ type: 'remoteStart', now: BASE, request: { transactionId: Buffer.alloc(16, 2), pileCode, gunCode: gun02, logicalCard: '0000000000000002' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
    expect(second.gunState.startAttempt).toMatchObject({ ratedPowerWatts: 100_000n, clockOffsetMs: 2_000 })

    await first.dispatch({ type: 'startupFailed', now: BASE + 1, failure: 'device-fault' })
    expect(runtime.platformSettingsSnapshot().localSettings).toEqual(pending)
    await second.dispatch({ type: 'startupFailed', now: BASE + 2, failure: 'device-fault' })
    expect(runtime.platformSettingsSnapshot().localSettings).toEqual({
      effective: { ratedPowerWatts: '80000', testClockOffsetMs: 3_000 }, pending: undefined,
    })

    await first.dispatch({ type: 'remoteStart', now: BASE + 3, request: { transactionId: Buffer.alloc(16, 3), pileCode, gunCode, logicalCard: '0000000000000003' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
    expect(first.gunState.startAttempt).toMatchObject({ ratedPowerWatts: 80_000n, clockOffsetMs: 3_000 })
    await runtime.stop()
  })

  it('rejects an invalid local combined clock without replacing effective settings', async () => {
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), now: () => BASE,
    })
    await runtime.start()
    const before = runtime.platformSettingsSnapshot().localSettings

    expect(() => runtime.updateLocalSettings({ testClockOffsetMs: Number.MAX_SAFE_INTEGER })).toThrowError(
      expect.objectContaining({ field: 'combinedClockOffsetMs' }),
    )
    expect(runtime.platformSettingsSnapshot().localSettings).toEqual(before)
    await runtime.stop()
  })

  it.each([
    [new Date(2000, 0, 1).getTime(), new Date(2000, 0, 1).getTime() - BASE],
    [new Date(2099, 0, 1).getTime(), new Date(2099, 0, 1).getTime() - BASE],
  ] as const)('rejects platform time %s when the local offset makes the combined clock unserializable', async (platformTime, localOffset) => {
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, now: () => BASE })
    await runtime.start()
    runtime.updateLocalSettings({ testClockOffsetMs: localOffset })
    const before = runtime.platformSettingsSnapshot()

    transport.emit('frame', {
      sequence: 156, encryption: 0, type: MessageType.TIME_SETTING,
      body: timeSettingCodec.encode({ pileCode, time: new Date(platformTime) }),
    })
    await vi.waitFor(() => expect(transport.responses).toHaveLength(1))

    const after = runtime.platformSettingsSnapshot()
    expect(after.platformClockOffsetMs).toBe(before.platformClockOffsetMs)
    expect(after.localSettings).toEqual(before.localSettings)
    expect(after.history.at(-1)).toMatchObject({ frameType: MessageType.TIME_SETTING, result: 'failure' })
    expect(timeResponseCodec.decode(transport.responses[0].body).time.getTime()).toBe(BASE)
    await runtime.stop()
  })

  it('revalidates a pending local clock against the system time when it becomes effective', async () => {
    let now = new Date(2099, 11, 31, 23, 59, 58).getTime()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), now: () => now,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now })
    await gun.dispatch({
      type: 'remoteStart', now,
      request: { transactionId: Buffer.alloc(16, 7), pileCode, gunCode, logicalCard: '0000000000000007' as never, physicalCard: Buffer.alloc(8), balance: 1n },
    })
    const pending = runtime.updateLocalSettings({ testClockOffsetMs: 1_000 })
    now += 2_000

    await expect(gun.dispatch({ type: 'startupFailed', now, failure: 'device-fault' })).rejects.toThrowError(
      expect.objectContaining({ field: 'effectiveTime' }),
    )
    expect(runtime.platformSettingsSnapshot().localSettings).toEqual(pending)
    await runtime.stop()
  })

  it('does not commit charging when billing initialization rejects the frozen clock', async () => {
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), now: () => BASE,
    })
    await runtime.start()
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now: BASE })
    await gun.dispatch({
      type: 'remoteStart', now: BASE,
      request: { transactionId: Buffer.alloc(16, 8), pileCode, gunCode, logicalCard: '0000000000000008' as never, physicalCard: Buffer.alloc(8), balance: 1n },
    })
    const mutable = gun as unknown as { state: GunState }
    mutable.state = {
      ...mutable.state,
      startAttempt: { ...mutable.state.startAttempt!, clockOffsetMs: Number.MAX_SAFE_INTEGER },
    }

    await expect(gun.dispatch({ type: 'enterCharging', now: BASE })).rejects.toThrow()
    expect(gun.gunState.phase).toBe('starting')
    await runtime.stop()
  })

  it.each([
    MessageType.PLATFORM_BALANCE_UPDATE,
    MessageType.WORK_SETTING,
    MessageType.TIME_SETTING,
    MessageType.BILLING_MODEL_SETTING,
  ] as const)('records an owned unchanged effective snapshot for malformed frame 0x%s', async (type) => {
    const transport = new Transport()
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model, transport, now: () => BASE })
    await runtime.start()
    const before = runtime.platformSettingsSnapshot()
    transport.emit('frame', { sequence: type, encryption: 0, type, body: Buffer.alloc(0) })
    await vi.waitFor(() => expect(transport.responses).toHaveLength(1))
    const after = runtime.platformSettingsSnapshot()
    const history = after.history.at(-1)!
    expect(history).toMatchObject({ frameType: type, result: 'failure' })
    expect(history).toHaveProperty('prior')
    expect(history).toHaveProperty('next')
    expect(history.prior).toEqual(history.next)
    expect(after.balances).toEqual(before.balances)
    expect(after.workAllowed).toBe(before.workAllowed)
    expect(after.powerPercent).toBe(before.powerPercent)
    expect(after.platformClockOffsetMs).toBe(before.platformClockOffsetMs)
    expect(after.billingModel).toEqual(before.billingModel)
    const roundTrip = JSON.parse(JSON.stringify(after)) as typeof after
    const serializedHistory = roundTrip.history.at(-1)!
    expect(serializedHistory).toHaveProperty('prior')
    expect(serializedHistory).toHaveProperty('next')
    expect(serializedHistory.prior).toEqual(serializedHistory.next)
    await runtime.stop()
  })

  it.each(['success', 'failure'] as const)('keeps pile-local updates pending until blocked settlement effects finish with %s', async (outcome) => {
    let releaseSettlement!: () => void
    let markSettlementStarted!: () => void
    const settlementStarted = new Promise<void>((resolve) => { markSettlementStarted = resolve })
    const settlementGate = new Promise<void>((resolve) => { releaseSettlement = resolve })
    class BlockingRepository extends InMemoryBillRetryRepository {
      block = false
      override async stageSettlement(state: BillRetryState, signal?: AbortSignal): Promise<void> {
        if (this.block) {
          markSettlementStarted()
          await settlementGate
          if (outcome === 'failure') throw new Error('settlement persistence failed')
        }
        await super.stageSettlement(state, signal)
      }
    }
    const repository = new BlockingRepository()
    const runtime = new PileRuntime({
      pileCode, pileType: 'AC', gunCodes: [gunCode], billingModel: model,
      transport: new Transport(), now: () => BASE, ratedPowerWatts: 100_000n,
      billRetryRepository: repository,
    })
    await runtime.start()
    runtime.updateLocalSettings({ testClockOffsetMs: 2_000 })
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now: BASE })
    await gun.dispatch({ type: 'remoteStart', now: BASE, request: { transactionId: Buffer.alloc(16, 9), pileCode, gunCode, logicalCard: '0000000000000009' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
    await gun.dispatch({ type: 'enterCharging', now: BASE })
    repository.block = true

    const settling = gun.dispatch({ type: 'localStop', now: BASE + 1_000 })
    await settlementStarted
    expect(gun.gunState.startAttempt).toBeUndefined()
    const duringEffects = runtime.updateLocalSettings({ ratedPowerWatts: 80_000n, testClockOffsetMs: 3_000 })
    expect(duringEffects).toEqual({
      effective: { ratedPowerWatts: '100000', testClockOffsetMs: 2_000 },
      pending: { ratedPowerWatts: '80000', testClockOffsetMs: 3_000 },
    })

    releaseSettlement()
    if (outcome === 'failure') await expect(settling).rejects.toThrow('settlement persistence failed')
    else await expect(settling).resolves.toBe(true)
    expect(runtime.platformSettingsSnapshot().localSettings).toEqual({
      effective: { ratedPowerWatts: '80000', testClockOffsetMs: 3_000 }, pending: undefined,
    })
    await runtime.stop()
  })
})
