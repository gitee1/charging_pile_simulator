import { Buffer } from 'node:buffer'

import { describe, expect, expectTypeOf, it } from 'vitest'

import {
  BillingEngine,
  type BillingSnapshot,
} from '../../../src/core/billing/engine'
import { ProtocolClock } from '../../../src/core/billing/clock'
import type { BillingModel } from '../../../src/core/billing/model'
import {
  createGunCode,
  createLogicalCard,
  createLossPercent,
  createModelCode,
  createPileCode,
  createRawRate,
  codecMap,
  MessageType,
  type PileStartRequest,
  type PlatformStartResponse,
  type RemoteStartRequest,
} from '../../../src/core/protocol/messages'
import {
  createInitialGunState,
  GUN_STOP_REASON,
  reduceGun,
  TRANSACTION_LEDGER_LIMIT,
  type DcProtocolProfile,
  type GunEffect,
  type GunCommand,
  type GunFault,
  type InitialGunOptions,
  type GunState,
  type StopCause,
} from '../../../src/core/domain/gun-machine'

const PILE = createPileCode('00123456789012')
const OTHER_PILE = createPileCode('99123456789012')
const GUN = createGunCode('01')
const OTHER_GUN = createGunCode('02')
const TRANSACTION = Buffer.from('20260715123456000000000000000001', 'hex')
const OTHER_TRANSACTION = Buffer.from('20260715123456000000000000000002', 'hex')
const PHYSICAL_CARD = Buffer.from('0102030405060708', 'hex')
const LOGICAL_CARD = createLogicalCard('1234567890123456')
const BASE = Date.parse('2026-07-15T04:00:00.000Z')
const at = (offsetMs: number) => BASE + offsetMs
const MODEL: BillingModel = {
  modelCode: createModelCode('0001'),
  sharpElectricityRate: createRawRate(80_000n),
  sharpServiceRate: createRawRate(40_000n),
  peakElectricityRate: createRawRate(70_000n),
  peakServiceRate: createRawRate(30_000n),
  flatElectricityRate: createRawRate(60_000n),
  flatServiceRate: createRawRate(20_000n),
  valleyElectricityRate: createRawRate(50_000n),
  valleyServiceRate: createRawRate(10_000n),
  lossPercent: createLossPercent(5),
  periods: Array.from({ length: 48 }, (_, index) => (index % 4) as 0 | 1 | 2 | 3),
}
const DC_PROFILE: DcProtocolProfile = {
  handshake: {
    bmsProtocolVersion: Buffer.from([1, 0, 2]),
    batteryType: 6,
    ratedCapacityTenthsAh: 1234,
    ratedTotalVoltageTenths: 6789,
    manufacturer: 'YKC1',
    batteryPackSerial: Buffer.from('12345678', 'hex'),
    manufactureYear: 2025,
    manufactureMonth: 12,
    manufactureDay: 31,
    chargeCount: 99n,
    property: 1,
    vin: 'LDC123456789ABCDE',
    softwareVersion: Buffer.from('0102030405060708', 'hex'),
  },
  parameters: {
    maxCellVoltageHundredths: 430,
    maxChargeCurrentTenths: -800,
    nominalEnergyTenths: 700,
    maxTotalVoltageTenths: 8000,
    maxTemperatureCelsius: 55,
    socTenthsPercent: 200,
    currentBatteryVoltageRaw: 7000,
    chargerMaxOutputVoltageTenths: 9000,
    chargerMinOutputVoltageTenths: 2000,
    chargerMaxOutputCurrentTenths: 2500,
    chargerMinOutputCurrentTenths: -400,
  },
  chargingEnd: {
    minCellVoltageHundredths: 300,
    maxCellVoltageHundredths: 420,
    minBatteryTemperatureCelsius: 10,
    maxBatteryTemperatureCelsius: 45,
    chargerNumber: 7n,
  },
}

const DEFAULT_OPTIONS = {
    pileCode: PILE,
    gunCode: GUN,
    pileType: 'AC',
    connected: true,
    workAllowed: true,
    unpluggedStartPolicy: 'V16_WAIT_60_SECONDS',
    authTimeoutMs: 30_000,
    billingModel: MODEL,
    clockOffsetMs: 8 * 60 * 60 * 1000,
    meterStart4: 12_000n,
    initialSocPercent: 20,
    dcProfile: DC_PROFILE,
} satisfies InitialGunOptions

function state(
  overrides: Omit<Partial<InitialGunOptions>, 'billingModel'> & {
    billingModel?: BillingModel | undefined
  } = {},
): GunState {
  const { billingModel, ...required } = { ...DEFAULT_OPTIONS, ...overrides }
  return createInitialGunState(
    billingModel === undefined ? required : { ...required, billingModel },
  )
}

function remoteRequest(overrides: Partial<RemoteStartRequest> = {}): RemoteStartRequest {
  return {
    pileCode: PILE,
    gunCode: GUN,
    transactionId: Buffer.from(TRANSACTION),
    logicalCard: LOGICAL_CARD,
    physicalCard: Buffer.from(PHYSICAL_CARD),
    balance: 100_000n,
    ...overrides,
  }
}

function authRequest(method: 'card' | 'vin'): PileStartRequest {
  return {
    pileCode: PILE,
    gunCode: GUN,
    startMethod: method === 'card' ? 2 : 3,
    passwordRequired: 0,
    physicalCard: method === 'card' ? Buffer.from(PHYSICAL_CARD) : Buffer.alloc(8),
    passwordMd5: Buffer.alloc(16),
    vin: method === 'vin' ? 'LDC123456789ABCDE' : '',
  }
}

function authResponse(overrides: Partial<PlatformStartResponse> = {}): PlatformStartResponse {
  return {
    pileCode: PILE,
    gunCode: GUN,
    transactionId: Buffer.from(TRANSACTION),
    logicalCard: LOGICAL_CARD,
    balance: 100_000n,
    result: 1,
    failureReason: 1,
    ...overrides,
  }
}

function messages(effects: readonly GunEffect[]) {
  return effects.filter((effect) => effect.type === 'send').map((effect) => effect.message)
}

function scheduled(
  effects: readonly GunEffect[],
  timer:
    | 'auth-deadline'
    | 'unplugged-window'
    | 'startup-deadline'
    | 'settlement-deadline',
) {
  const effect = effects.find(
    (candidate) => candidate.type === 'schedule' && candidate.timer === timer,
  )
  if (!effect || effect.type !== 'schedule')
    throw new Error(`missing ${timer} schedule`)
  return effect
}

function fireTimer(
  current: GunState,
  timer:
    | 'auth-deadline'
    | 'unplugged-window'
    | 'startup-deadline'
    | 'settlement-deadline',
  now?: number,
): GunCommand {
  const registration = current.timers[timer]
  if (!registration) throw new Error(`missing ${timer} registration`)
  return {
    type: 'timerFired',
    ...registration,
    now: now ?? registration.dueAt,
  }
}

function transactionFromIndex(index: number): Buffer {
  const transactionId = Buffer.alloc(16)
  transactionId.writeUInt32BE(index, 12)
  return transactionId
}

function authorizationCommand(
  current: GunState,
  now: number,
  response: PlatformStartResponse,
): GunCommand {
  const generation = current.authAttempt?.generation
  if (generation === undefined) throw new Error('missing auth generation')
  return { type: 'authorizationResponse', now, generation, response }
}

function startCharging(initial: GunState, pileType: 'AC' | 'DC' = 'AC'): GunState {
  let current = pileType === initial.pileType ? initial : state({ pileType })
  current = reduceGun(current, { type: 'plugIn', now: at(1_000) }).state
  current = reduceGun(current, {
    type: 'remoteStart',
    now: at(2_000),
    request: remoteRequest(),
  }).state
  return reduceGun(current, { type: 'enterCharging', now: at(3_000) }).state
}

function meteredSnapshot(
  current: GunState,
  now: number,
  overrides: Partial<BillingSnapshot> = {},
): BillingSnapshot {
  const previous = current.startAttempt?.snapshot
  if (!previous || !current.startAttempt) throw new Error('missing active snapshot')
  const totalEnergy4 = 10_000n
  const totalLossEnergy4 = 10_500n
  const totalAmount4 = 12_600n
  return {
    startTime: new Date(previous.startTime),
    endTime: new Date(now + current.startAttempt.clockOffsetMs),
    meterStart4: previous.meterStart4,
    meterEnd4: previous.meterStart4 + totalEnergy4,
    totalEnergy4,
    totalLossEnergy4,
    totalAmount4,
    socPercent: 75,
    buckets: {
      sharp: {
        price5: previous.buckets.sharp.price5,
        energy4: totalEnergy4,
        lossEnergy4: totalLossEnergy4,
        amount4: totalAmount4,
      },
      peak: { ...previous.buckets.peak },
      flat: { ...previous.buckets.flat },
      valley: { ...previous.buckets.valley },
    },
    ...overrides,
  }
}

function engineSnapshot(
  current: GunState,
  now: number,
  powerWatts: bigint,
): BillingSnapshot {
  const attempt = current.startAttempt
  if (!attempt) throw new Error('missing active attempt')
  const startSystemTimeMs = attempt.snapshot.startTime.getTime() - attempt.clockOffsetMs
  const clock = new ProtocolClock(() => startSystemTimeMs)
  clock.enableTestOffset(attempt.clockOffsetMs)
  const engine = new BillingEngine({
    attempt: clock.createStartAttempt(attempt.model),
    startSystemTimeMs,
    meterStart4: attempt.snapshot.meterStart4,
    batteryCapacityWh: 100_000n,
    initialSocPercent: current.initialSocPercent,
  })
  engine.advance({ systemTimeMs: now, powerWatts, speed: 1 })
  return engine.snapshot()
}

describe('physical gun state', () => {
  it('exposes only injectable on-site faults to setFault', () => {
    expectTypeOf<GunFault>().toEqualTypeOf<
      'device-fault' | 'module-fault' | 'temperature' | 'electronic-lock'
    >()
    expectTypeOf<Extract<GunCommand, { type: 'setFault' }>['fault']>().toEqualTypeOf<
      GunFault
    >()
  })

  it.each(['AC', 'DC'] as const)('starts an %s gun idle, at home and unplugged', (pileType) => {
    const initial = state({ pileType })
    expect(initial).toMatchObject({
      pileType,
      phase: 'idle',
      atHome: true,
      pluggedIn: false,
      emergencyStopped: false,
    })
    expect(initial.fault).toBeUndefined()
  })

  it('keeps plugged vehicle and returned gun mutually exclusive', () => {
    const taken = reduceGun(state(), { type: 'takeGun', now: at(1) }).state
    expect(taken).toMatchObject({ atHome: false, pluggedIn: false })
    const plugged = reduceGun(taken, { type: 'plugIn', now: at(2) }).state
    expect(plugged).toMatchObject({ atHome: false, pluggedIn: true })
    const returned = reduceGun(plugged, { type: 'returnGun', now: at(3) }).state
    expect(returned).toMatchObject({ atHome: true, pluggedIn: false })
    const pluggedFromHome = reduceGun(state(), { type: 'plugIn', now: at(4) }).state
    expect(pluggedFromHome).toMatchObject({ atHome: false, pluggedIn: true })
    expect(reduceGun(pluggedFromHome, { type: 'unplug', now: at(5) }).state).toMatchObject({
      atHome: false,
      pluggedIn: false,
    })
  })

  it.each([
    [{ type: 'returnGun', now: at(1) }, '枪已归位'],
    [{ type: 'unplug', now: at(1) }, '车辆未连接'],
    [{ type: 'clearFault', now: at(1) }, '当前无故障'],
    [{ type: 'resetEmergencyStop', now: at(1) }, '急停未触发'],
    [{ type: 'localStop', now: at(1) }, '当前未充电'],
  ] as const)('rejects unavailable command with reason', (command, reason) => {
    const transition = reduceGun(state(), command)
    expect(transition).toMatchObject({ accepted: false, reason })
    expect(transition.state).toEqual(transition.previousState)
    expect(transition.state).not.toBe(transition.previousState)
  })

  it('requires explicit clear and reset after fault and emergency stop', () => {
    let current = reduceGun(state(), {
      type: 'setFault',
      now: at(1),
      fault: 'device-fault',
    }).state
    current = reduceGun(current, { type: 'emergencyStop', now: at(2) }).state
    expect(current).toMatchObject({ fault: 'device-fault', emergencyStopped: true })
    current = reduceGun(current, { type: 'clearFault', now: at(3) }).state
    expect(current).toMatchObject({ fault: undefined, emergencyStopped: true })
    current = reduceGun(current, { type: 'resetEmergencyStop', now: at(4) }).state
    expect(current).toMatchObject({ fault: undefined, emergencyStopped: false })
  })
})

describe('remote start policies', () => {
  it('locks model and clock on valid 0x34, replies success, and starts deadline', () => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(900) }).state
    const transition = reduceGun(plugged, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    expect(transition.state.startAttempt).toMatchObject({
      createdAt: at(1_000),
      clockOffsetMs: 28_800_000,
      source: 'remote',
    })
    expect(transition.state.startAttempt?.model).not.toBe(MODEL)
    expect(messages(transition.effects)).toContainEqual({
      type: MessageType.REMOTE_START_RESPONSE,
      body: expect.objectContaining({ result: 1, failureReason: 0 }),
    })
    expect(transition.effects).toContainEqual(expect.objectContaining({
      type: 'schedule',
      timer: 'startup-deadline',
      dueAt: at(91_000),
    }))
  })

  it.each([
    [OTHER_PILE, GUN, 1],
    [PILE, OTHER_GUN, 1],
  ] as const)('rejects wrong pile/gun without creating order or bill', (pileCode, gunCode, reason) => {
    const transition = reduceGun(state(), {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest({ pileCode, gunCode }),
    })
    expect(transition.state.startAttempt).toBeUndefined()
    expect(transition.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(messages(transition.effects)[0]).toMatchObject({
      type: MessageType.REMOTE_START_RESPONSE,
      body: { result: 0, failureReason: reason },
    })
  })

  it('V1.6 replies unplugged failure then reuses the transaction for success in 60 seconds', () => {
    const first = reduceGun(state(), {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    expect(first.state.phase).toBe('waiting-for-plug')
    expect(messages(first.effects)[0]).toMatchObject({
      type: MessageType.REMOTE_START_RESPONSE,
      body: { result: 0, failureReason: 5 },
    })
    expect(first.effects).toContainEqual(expect.objectContaining({
      type: 'schedule',
      timer: 'unplugged-window',
      dueAt: at(61_000),
    }))
    const plugged = reduceGun(first.state, { type: 'plugIn', now: at(60_999) })
    expect(plugged.state.phase).toBe('starting')
    expect(messages(plugged.effects)[0]).toMatchObject({
      type: MessageType.REMOTE_START_RESPONSE,
      body: { transactionId: TRANSACTION, result: 1, failureReason: 0 },
    })
  })

  it.each([
    [{ type: 'setFault', fault: 'module-fault' }, 0x4f],
    [{ type: 'setFault', fault: 'temperature' }, 0x53],
    [{ type: 'setFault', fault: 'electronic-lock' }, 0x55],
    [{ type: 'emergencyStop' }, 0x50],
  ] as const)(
    'terminates the unplugged window when the site becomes unsafe',
    (unsafe, stopReason) => {
      const waiting = reduceGun(state(), {
        type: 'remoteStart',
        now: at(1_000),
        request: remoteRequest(),
      }).state
      const failed = reduceGun(waiting, { ...unsafe, now: at(2_000) })
      expect(failed.previousState).toEqual(waiting)
      expect(failed.state.phase).toBe('idle')
      expect(failed.effects).toContainEqual(expect.objectContaining({
        type: 'cancel',
        timer: 'unplugged-window',
      }))
      expect(failed.effects.find((effect) => effect.type === 'persistBill')?.bill.record).toMatchObject({
        stopReason,
        totalEnergyTenThousandths: 0n,
      })
      const plugged = reduceGun(failed.state, { type: 'plugIn', now: at(3_000) })
      expect(messages(plugged.effects).some((message) => message.type === 0x33)).toBe(false)
    },
  )

  it.each([
    [{ type: 'unplug' }, 0x4b],
    [{ type: 'setFault', fault: 'module-fault' }, 0x4f],
    [{ type: 'emergencyStop' }, 0x50],
  ] as const)(
    'terminates a starting attempt when the site becomes unsafe',
    (unsafe, stopReason) => {
      const plugged = reduceGun(state(), { type: 'plugIn', now: at(500) }).state
      const starting = reduceGun(plugged, {
        type: 'remoteStart',
        now: at(1_000),
        request: remoteRequest(),
      }).state
      const failed = reduceGun(starting, { ...unsafe, now: at(2_000) })
      expect(failed.previousState).toEqual(starting)
      expect(failed.state.phase).toBe('idle')
      expect(failed.effects).toContainEqual(expect.objectContaining({
        type: 'cancel',
        timer: 'startup-deadline',
      }))
      expect(failed.effects.find((effect) => effect.type === 'persistBill')?.bill.record.stopReason).toBe(stopReason)
      expect(reduceGun(failed.state, { type: 'enterCharging', now: at(3_000) }).accepted).toBe(false)
    },
  )

  it.each([
    ['V16_WAIT_60_SECONDS', 'timerFired'],
    ['STRICT_IMMEDIATE_FAILURE', 'remoteStart'],
  ] as const)('finalizes unplugged failure for %s with a zero bill', (policy, finalizer) => {
    const initial = state({ unpluggedStartPolicy: policy })
    const first = reduceGun(initial, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    const final = finalizer === 'timerFired'
      ? reduceGun(first.state, fireTimer(first.state, 'unplugged-window'))
      : first
    const bill = final.effects.find((effect) => effect.type === 'persistBill')
    expect(final.state.phase).toBe('idle')
    if (policy === 'STRICT_IMMEDIATE_FAILURE') {
      expect(first.previousState).toMatchObject(initial)
      expect(first.previousState).not.toBe(initial)
    }
    expect(bill?.bill.record).toMatchObject({
      transactionId: TRANSACTION,
      stopReason: 0x4b,
      totalEnergyTenThousandths: 0n,
      startTime: new Date(at(1_000) + 28_800_000),
      endTime: new Date(at(finalizer === 'timerFired' ? 61_000 : 1_000) + 28_800_000),
    })
    expect(messages(final.effects)).toContainEqual({
      type: MessageType.TRANSACTION_RECORD,
      body: bill?.bill.record,
    })
    const latePlug = reduceGun(final.state, { type: 'plugIn', now: at(61_001) })
    expect(messages(latePlug.effects).some((message) => message.type === MessageType.REMOTE_START_RESPONSE)).toBe(false)
  })

  it('fails a successful response that does not reach charging within 90 seconds', () => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(500) }).state
    const start = reduceGun(plugged, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    const timeout = reduceGun(
      start.state,
      fireTimer(start.state, 'startup-deadline'),
    )
    expect(timeout.state.phase).toBe('idle')
    expect(timeout.effects.find((effect) => effect.type === 'persistBill')?.bill.record).toMatchObject({
      stopReason: 0x65,
      totalEnergyTenThousandths: 0n,
    })
  })

  it('rejects starts without a valid billing model', () => {
    const transition = reduceGun(state({ billingModel: undefined }), {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    expect(transition.state.startAttempt).toBeUndefined()
    expect(messages(transition.effects)[0]).toMatchObject({
      type: MessageType.REMOTE_START_RESPONSE,
      body: { result: 0, failureReason: 3 },
    })
  })

  it('bills a second 0x34 as failed without replacing the active order', () => {
    const initialCharging = startCharging(state())
    const charging = reduceGun(initialCharging, {
      type: 'meterSnapshot',
      now: at(3_500),
      snapshot: meteredSnapshot(initialCharging, at(3_500)),
    }).state
    const transition = reduceGun(charging, {
      type: 'remoteStart',
      now: at(4_000),
      request: remoteRequest({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
    })
    expect(transition.state.phase).toBe('charging')
    expect(transition.state.startAttempt?.transactionId).toEqual(TRANSACTION)
    expect(messages(transition.effects)[0]).toMatchObject({
      type: MessageType.REMOTE_START_RESPONSE,
      body: {
        transactionId: OTHER_TRANSACTION,
        result: 0,
        failureReason: 2,
      },
    })
    expect(transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record).toMatchObject({
      transactionId: OTHER_TRANSACTION,
      stopReason: 0x65,
      meterStartTenThousandths: 22_000n,
      meterEndTenThousandths: 22_000n,
      totalEnergyTenThousandths: 0n,
    })
  })

  it.each(['waiting-for-plug', 'starting', 'charging'] as const)(
    'treats the same active transaction as idempotent in %s',
    (phase) => {
      let current = state()
      if (phase !== 'waiting-for-plug') {
        current = reduceGun(current, { type: 'plugIn', now: at(100) }).state
      }
      current = reduceGun(current, {
        type: 'remoteStart',
        now: at(1_000),
        request: remoteRequest(),
      }).state
      if (phase === 'charging') {
        current = reduceGun(current, {
          type: 'enterCharging',
          now: at(2_000),
        }).state
      }
      const timersBefore = current.timers
      const duplicate = reduceGun(current, {
        type: 'remoteStart',
        now: at(3_000),
        request: remoteRequest(),
      })
      expect(duplicate.state.phase).toBe(phase)
      expect(duplicate.state.startAttempt?.transactionId).toEqual(TRANSACTION)
      expect(duplicate.state.timers).toEqual(timersBefore)
      expect(duplicate.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
      expect(duplicate.effects.some((effect) => effect.type === 'schedule')).toBe(false)
      expect(messages(duplicate.effects)).toEqual([
        {
          type: MessageType.REMOTE_START_RESPONSE,
          body: expect.objectContaining({
            transactionId: TRANSACTION,
            result: phase === 'waiting-for-plug' ? 0 : 1,
            failureReason: phase === 'waiting-for-plug' ? 5 : 0,
          }),
        },
      ])
    },
  )
})

describe('card and VIN authorization', () => {
  it.each(['card', 'vin'] as const)('disabling work cancels a waiting %s authorization', (method) => {
    const waiting = reduceGun(
      reduceGun(state(), { type: 'plugIn', now: at(100) }).state,
      { type: 'beginAuthorization', now: at(1_000), method, request: authRequest(method) },
    ).state

    const transition = reduceGun(waiting, { type: 'setWorkAllowed', now: at(2_000), allowed: false } as never)

    expect(transition.accepted).toBe(true)
    expect(transition.state).toMatchObject({ phase: 'idle', workAllowed: false })
    expect(transition.state.authAttempt).toBeUndefined()
    expect(transition.effects).toContainEqual(expect.objectContaining({ type: 'cancel', timer: 'auth-deadline' }))
    expect(transition.effects).toContainEqual({
      type: 'event',
      event: { kind: 'authorization-cancelled-work-disabled', at: at(2_000) },
    })
  })

  it('rejects authorization success when work is already disabled', () => {
    const waiting = reduceGun(
      reduceGun(state(), { type: 'plugIn', now: at(100) }).state,
      { type: 'beginAuthorization', now: at(1_000), method: 'card', request: authRequest('card') },
    ).state

    const transition = reduceGun(
      { ...waiting, workAllowed: false },
      authorizationCommand(waiting, at(2_000), authResponse()),
    )

    expect(transition.state).toMatchObject({ phase: 'idle', workAllowed: false })
    expect(transition.state.authAttempt).toBeUndefined()
    expect(transition.state.startAttempt).toBeUndefined()
    expect(transition.effects).toContainEqual(expect.objectContaining({ type: 'cancel', timer: 'auth-deadline' }))
    expect(transition.effects).toContainEqual(expect.objectContaining({
      type: 'event', event: expect.objectContaining({ kind: 'authorization-cancelled-work-disabled' }),
    }))
  })

  it.each(['card', 'vin'] as const)('0x31 %s creates only an auth attempt', (method) => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
    const transition = reduceGun(plugged, {
      type: 'beginAuthorization',
      now: at(1_000),
      method,
      request: authRequest(method),
    })
    expect(transition.state).toMatchObject({ phase: 'waiting-for-auth' })
    expect(transition.state.authAttempt).toMatchObject({ method, createdAt: at(1_000) })
    expect(transition.state.startAttempt).toBeUndefined()
    expect(messages(transition.effects)).toEqual([
      { type: MessageType.PILE_START_REQUEST, body: authRequest(method) },
    ])
    expect(transition.effects).toContainEqual(expect.objectContaining({
      type: 'schedule',
      timer: 'auth-deadline',
      dueAt: at(31_000),
    }))
  })

  it('locks model/clock and platform transaction at successful 0x32 response time', () => {
    const waiting = reduceGun(
      reduceGun(state(), { type: 'plugIn', now: at(100) }).state,
      { type: 'beginAuthorization', now: at(1_000), method: 'card', request: authRequest('card') },
    ).state
    const transition = reduceGun(
      waiting,
      authorizationCommand(waiting, at(5_000), authResponse()),
    )
    expect(transition.state.phase).toBe('starting')
    expect(transition.state.startAttempt).toMatchObject({
      createdAt: at(5_000),
      clockOffsetMs: 28_800_000,
      source: 'card',
      transactionId: TRANSACTION,
    })
    expect(transition.effects).toContainEqual(expect.objectContaining({ type: 'cancel', timer: 'auth-deadline' }))
    expect(transition.effects).toContainEqual(expect.objectContaining({
      type: 'schedule',
      timer: 'startup-deadline',
      dueAt: at(95_000),
    }))
  })

  it.each(['explicit failure', 'timeout'] as const)('%s ends waiting with an event and no bill', (kind) => {
    const waiting = reduceGun(
      reduceGun(state(), { type: 'plugIn', now: at(100) }).state,
      {
        type: 'beginAuthorization',
        now: at(1_000),
        method: 'vin',
        request: authRequest('vin'),
      },
    ).state
    const transition = reduceGun(
      waiting,
      kind === 'timeout'
        ? fireTimer(waiting, 'auth-deadline')
        : authorizationCommand(
            waiting,
            at(2_000),
            authResponse({ result: 0 }),
          ),
    )
    expect(transition.state.phase).toBe('idle')
    expect(transition.state.authAttempt).toBeUndefined()
    expect(transition.effects.some((effect) => effect.type === 'event')).toBe(true)
    expect(transition.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
  })

  it('creates a mapped zero bill when startup fails after authorization success', () => {
    const waiting = reduceGun(
      reduceGun(state(), { type: 'plugIn', now: at(100) }).state,
      {
        type: 'beginAuthorization',
        now: at(1_000),
        method: 'vin',
        request: authRequest('vin'),
      },
    ).state
    const authorized = reduceGun(
      waiting,
      authorizationCommand(
        waiting,
        at(5_000),
        authResponse({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
      ),
    ).state
    const failed = reduceGun(authorized, {
      type: 'startupFailed',
      now: at(6_000),
      failure: 'bms-not-ready',
    })
    expect(failed.effects.find((effect) => effect.type === 'persistBill')?.bill.record).toMatchObject({
      transactionId: OTHER_TRANSACTION,
      startTime: new Date(at(5_000) + 28_800_000),
      endTime: new Date(at(6_000) + 28_800_000),
      stopReason: 0x52,
      transactionType: 5,
      totalEnergyTenThousandths: 0n,
    })
    expect(messages(failed.effects).some((message) => message.type === MessageType.REMOTE_START_RESPONSE)).toBe(false)
  })

  it.each([
    [{ type: 'unplug' }, 0x4b],
    [{ type: 'setFault', fault: 'module-fault' }, 0x4f],
    [{ type: 'emergencyStop' }, 0x50],
  ] as const)(
    'creates the 0x32 attempt before failing an unsafe authorization start',
    (unsafe, stopReason) => {
      const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
      const waiting = reduceGun(plugged, {
        type: 'beginAuthorization',
        now: at(1_000),
        method: 'vin',
        request: authRequest('vin'),
      }).state
      const unsafeState = reduceGun(waiting, { ...unsafe, now: at(2_000) }).state
      const response = reduceGun(
        unsafeState,
        authorizationCommand(
          unsafeState,
          at(3_000),
          authResponse({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
        ),
      )
      expect(response.previousState).toEqual(unsafeState)
      expect(response.state.phase).toBe('idle')
      expect(response.effects).toContainEqual(expect.objectContaining({ type: 'cancel', timer: 'auth-deadline' }))
      expect(response.effects.find((effect) => effect.type === 'persistBill')?.bill.record).toMatchObject({
        transactionId: OTHER_TRANSACTION,
        startTime: new Date(at(3_000) + 28_800_000),
        stopReason,
        totalEnergyTenThousandths: 0n,
      })
      expect(messages(response.effects).some((message) => message.type === 0x33)).toBe(false)
    },
  )
})

describe('timer generations and authorization correlation', () => {
  it.each([
    ['unplugged-window', false],
    ['startup-deadline', true],
  ] as const)('rejects an early and repeated %s callback', (timer, plugFirst) => {
    let current = state()
    if (plugFirst) {
      current = reduceGun(current, { type: 'plugIn', now: at(100) }).state
    }
    const started = reduceGun(current, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    const registration = scheduled(started.effects, timer)
    const early = reduceGun(started.state, {
      type: 'timerFired',
      timer,
      token: registration.token,
      dueAt: registration.dueAt,
      now: registration.dueAt - 1,
    })
    expect(early.accepted).toBe(false)
    expect(early.state.phase).toBe(started.state.phase)
    const fired = reduceGun(started.state, {
      type: 'timerFired',
      timer,
      token: registration.token,
      dueAt: registration.dueAt,
      now: registration.dueAt,
    })
    expect(fired.accepted).toBe(true)
    expect(
      reduceGun(fired.state, {
        type: 'timerFired',
        timer,
        token: registration.token,
        dueAt: registration.dueAt,
        now: registration.dueAt + 1,
      }).accepted,
    ).toBe(false)
  })

  it('rejects a cancelled unplugged-window callback after plug success', () => {
    const waiting = reduceGun(state(), {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    const registration = scheduled(waiting.effects, 'unplugged-window')
    const plugged = reduceGun(waiting.state, {
      type: 'plugIn',
      now: at(2_000),
    })
    expect(
      reduceGun(plugged.state, {
        type: 'timerFired',
        timer: 'unplugged-window',
        token: registration.token,
        dueAt: registration.dueAt,
        now: registration.dueAt,
      }).accepted,
    ).toBe(false)
  })

  it('does not let an old unplugged callback terminate a new attempt', () => {
    const first = reduceGun(state(), {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    const oldRegistration = scheduled(first.effects, 'unplugged-window')
    const timedOut = reduceGun(first.state, {
      type: 'timerFired',
      timer: 'unplugged-window',
      token: oldRegistration.token,
      dueAt: oldRegistration.dueAt,
      now: oldRegistration.dueAt,
    })
    const second = reduceGun(timedOut.state, {
      type: 'remoteStart',
      now: oldRegistration.dueAt + 1,
      request: remoteRequest({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
    })
    const stale = reduceGun(second.state, {
      type: 'timerFired',
      timer: 'unplugged-window',
      token: oldRegistration.token,
      dueAt: oldRegistration.dueAt,
      now: oldRegistration.dueAt + 2,
    })
    expect(stale.accepted).toBe(false)
    expect(stale.state.startAttempt?.transactionId).toEqual(OTHER_TRANSACTION)
  })

  it('rejects early, repeated, cancelled, and stale auth callbacks', () => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
    const first = reduceGun(plugged, {
      type: 'beginAuthorization',
      now: at(1_000),
      method: 'card',
      request: authRequest('card'),
    })
    const oldTimer = scheduled(first.effects, 'auth-deadline')
    expect(
      reduceGun(first.state, {
        type: 'timerFired',
        timer: oldTimer.timer,
        token: oldTimer.token,
        dueAt: oldTimer.dueAt,
        now: oldTimer.dueAt - 1,
      }).accepted,
    ).toBe(false)
    const timedOut = reduceGun(
      first.state,
      fireTimer(first.state, 'auth-deadline'),
    )
    expect(
      reduceGun(timedOut.state, {
        type: 'timerFired',
        timer: oldTimer.timer,
        token: oldTimer.token,
        dueAt: oldTimer.dueAt,
        now: oldTimer.dueAt + 1,
      }).accepted,
    ).toBe(false)
    const second = reduceGun(timedOut.state, {
      type: 'beginAuthorization',
      now: oldTimer.dueAt + 2,
      method: 'card',
      request: authRequest('card'),
    })
    expect(
      reduceGun(second.state, {
        type: 'timerFired',
        timer: oldTimer.timer,
        token: oldTimer.token,
        dueAt: oldTimer.dueAt,
        now: oldTimer.dueAt + 3,
      }).accepted,
    ).toBe(false)
    const cancelled = reduceGun(
      second.state,
      authorizationCommand(
        second.state,
        oldTimer.dueAt + 4,
        authResponse({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
      ),
    )
    const secondTimer = scheduled(second.effects, 'auth-deadline')
    expect(
      reduceGun(cancelled.state, {
        type: 'timerFired',
        timer: secondTimer.timer,
        token: secondTimer.token,
        dueAt: secondTimer.dueAt,
        now: secondTimer.dueAt,
      }).accepted,
    ).toBe(false)
  })

  it('rejects a cancelled or stale startup callback', () => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
    const first = reduceGun(plugged, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    const oldTimer = scheduled(first.effects, 'startup-deadline')
    const entered = reduceGun(first.state, {
      type: 'enterCharging',
      now: at(2_000),
    })
    expect(
      reduceGun(entered.state, {
        type: 'timerFired',
        timer: oldTimer.timer,
        token: oldTimer.token,
        dueAt: oldTimer.dueAt,
        now: oldTimer.dueAt,
      }).accepted,
    ).toBe(false)

    const stopNow = at(3_000)
    const stopped = reduceGun(entered.state, {
      type: 'localStop',
      now: stopNow,
      snapshot: meteredSnapshot(entered.state, stopNow),
    })
    const second = reduceGun(stopped.state, {
      type: 'remoteStart',
      now: at(4_000),
      request: remoteRequest({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
    })
    expect(second.state.phase).toBe('starting')
    expect(
      reduceGun(second.state, {
        type: 'timerFired',
        timer: oldTimer.timer,
        token: oldTimer.token,
        dueAt: oldTimer.dueAt,
        now: oldTimer.dueAt + 1,
      }).accepted,
    ).toBe(false)
  })

  it.each([0, 1] as const)(
    'does not apply a late generation-A auth result %s to generation B',
    (result) => {
      const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
      const first = reduceGun(plugged, {
        type: 'beginAuthorization',
        now: at(1_000),
        method: 'card',
        request: authRequest('card'),
      })
      const firstTimer = scheduled(first.effects, 'auth-deadline')
      const timedOut = reduceGun(first.state, {
        type: 'timerFired',
        timer: 'auth-deadline',
        token: firstTimer.token,
        dueAt: firstTimer.dueAt,
        now: firstTimer.dueAt,
      })
      const second = reduceGun(timedOut.state, {
        type: 'beginAuthorization',
        now: firstTimer.dueAt + 1,
        method: 'card',
        request: authRequest('card'),
      })
      const late = reduceGun(second.state, {
        type: 'authorizationResponse',
        now: firstTimer.dueAt + 2,
        generation: first.state.authAttempt?.generation ?? -1,
        response: authResponse({ result }),
      })
      expect(late.accepted).toBe(false)
      expect(late.state.authAttempt?.generation).toBe(
        second.state.authAttempt?.generation,
      )
      expect(late.state.phase).toBe('waiting-for-auth')
    },
  )
})

describe('charging and stop settlement', () => {
  it('matches the V1.6 13.1 stop table on PDF physical pages 42-44', () => {
    expect(GUN_STOP_REASON).toEqual({
      'platform-stop': 0x40,
      disconnect: 0x83,
      'soc-target': 0x41,
      'energy-target': 0x42,
      'amount-target': 0x43,
      'time-target': 0x44,
      'local-stop': 0x45,
      'device-fault': 0x6a,
      unplugged: 0x6b,
      'module-fault': 0x71,
      'emergency-stop': 0x72,
      temperature: 0x74,
      'electronic-lock': 0x77,
    })
  })

  it('settles an injected BMS demand timeout with its protocol stop reason', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const now = at(4_000)
    const stopped = reduceGun(charging, {
      type: 'stopCharging',
      now,
      cause: 'bms-demand-timeout',
      snapshot: meteredSnapshot(charging, now),
    })

    expect(
      stopped.effects.find((effect) => effect.type === 'persistBill')?.bill.record
        .stopReason,
    ).toBe(0x5e)
  })

  it.each(['AC', 'DC'] as const)('%s enters charging with required protocol frames', (pileType) => {
    let current = state({ pileType })
    current = reduceGun(current, { type: 'plugIn', now: at(1_000) }).state
    current = reduceGun(current, {
      type: 'remoteStart',
      now: at(2_000),
      request: remoteRequest(),
    }).state
    const charging = reduceGun(current, { type: 'enterCharging', now: at(3_000) })
    expect(charging.state.phase).toBe('charging')
    const types = messages(charging.effects).map((message) => message.type)
    expect(types).toEqual(pileType === 'DC' ? [0x15, 0x17, 0x13] : [0x13])
    expect(messages(charging.effects).at(-1)?.body).toMatchObject({ status: 3 })
    if (pileType === 'DC') {
      expect(messages(charging.effects)[0]?.body).toMatchObject(DC_PROFILE.handshake)
      expect(messages(charging.effects)[1]?.body).toMatchObject(DC_PROFILE.parameters)
    }
  })

  const STOPS: readonly [StopCause, number, boolean][] = [
    ['platform-stop', 0x40, false],
    ['local-stop', 0x45, false],
    ['unplugged', 0x6b, true],
    ['emergency-stop', 0x72, true],
    ['module-fault', 0x71, true],
    ['device-fault', 0x6a, true],
    ['temperature', 0x74, true],
    ['electronic-lock', 0x77, true],
    ['soc-target', 0x41, false],
    ['energy-target', 0x42, false],
    ['amount-target', 0x43, false],
    ['time-target', 0x44, false],
  ]
  const CHARGER_STOP_FAULTS = {
    unplugged: 'chargingConnectorFault',
    'emergency-stop': 'emergencyStopFault',
    'module-fault': 'energyTransferFault',
    'device-fault': 'otherFault',
    temperature: 'chargerOvertemperatureFault',
    'electronic-lock': 'chargingConnectorFault',
  } as const

  function stopCommand(
    cause: StopCause,
    now: number,
    snapshot: BillingSnapshot,
  ): GunCommand {
    if (cause === 'platform-stop') {
      return {
        type: 'remoteStop',
        now,
        request: { pileCode: PILE, gunCode: GUN },
        snapshot,
      }
    }
    if (cause === 'local-stop') return { type: 'localStop', now, snapshot }
    if (cause === 'unplugged') return { type: 'unplug', now, snapshot }
    if (cause === 'emergency-stop')
      return { type: 'emergencyStop', now, snapshot }
    if (
      cause === 'module-fault' ||
      cause === 'device-fault' ||
      cause === 'temperature' ||
      cause === 'electronic-lock'
    ) {
      return { type: 'setFault', now, fault: cause, snapshot }
    }
    return { type: 'stopCharging', now, cause, snapshot }
  }

  const STOP_CASES = (['AC', 'DC'] as const).flatMap((pileType) =>
    STOPS.map(([cause, reason, abnormal]) => [
      pileType,
      cause,
      reason,
      abnormal,
    ] as const),
  )

  it.each(STOP_CASES)('%s stops for %s with exact reason %#', (pileType, cause, reason, abnormal) => {
    const current = startCharging(state({ pileType }), pileType)
    const stopNow = at(901_000)
    const finalSnapshot = meteredSnapshot(current, stopNow)
    const transition = reduceGun(
      current,
      stopCommand(cause, stopNow, finalSnapshot),
    )
    const sent = messages(transition.effects)
    const record = transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record
    expect(transition.state.phase).toBe('idle')
    expect(sent.map((message) => message.type)).toEqual(
      pileType === 'DC'
        ? cause === 'platform-stop'
          ? [0x35, 0x21, 0x19, 0x13, 0x3b]
          : [0x21, 0x19, 0x13, 0x3b]
        : cause === 'platform-stop'
          ? [0x35, 0x13, 0x3b]
        : [0x13, 0x3b],
    )
    expect(sent.find((message) => message.type === 0x13)?.body).toMatchObject({ status: abnormal ? 1 : 2 })
    expect(sent.find((message) => message.type === 0x13)?.body).toMatchObject({
      chargedMinutes: 15,
    })
    if (pileType === 'DC') {
      expect(sent.find((message) => message.type === 0x19)?.body).toMatchObject({
        chargedMinutes: 15,
        outputEnergyTenths: 10,
      })
    }
    if (pileType === 'DC') {
      const targetStop =
        cause === 'soc-target' ||
        cause === 'energy-target' ||
        cause === 'amount-target' ||
        cause === 'time-target'
      const manualStop = cause === 'local-stop' || cause === 'platform-stop'
      const selected = abnormal
        ? CHARGER_STOP_FAULTS[cause as keyof typeof CHARGER_STOP_FAULTS]
        : undefined
      expect(sent.find((message) => message.type === 0x21)?.body).toMatchObject({
        conditionReached: targetStop ? 1 : 0,
        manualStop: manualStop ? 1 : 0,
        faultStop: abnormal ? 1 : 0,
        bmsInitiatedStop: 0,
        chargerOvertemperatureFault:
          selected === 'chargerOvertemperatureFault' ? 1 : 0,
        chargingConnectorFault:
          selected === 'chargingConnectorFault' ? 1 : 0,
        energyTransferFault: selected === 'energyTransferFault' ? 1 : 0,
        emergencyStopFault: selected === 'emergencyStopFault' ? 1 : 0,
        otherFault: selected === 'otherFault' ? 1 : 0,
      })
    }
    expect(record).toMatchObject({
      stopReason: reason,
      totalEnergyTenThousandths: 10_000n,
      totalLossEnergyTenThousandths: 10_500n,
      totalAmountTenThousandths: 12_600n,
      meterStartTenThousandths: 12_000n,
      meterEndTenThousandths: 22_000n,
    })
    expect(transition.state.meterStart4).toBe(22_000n)
    expect(sent.at(-1)).toEqual({ type: MessageType.TRANSACTION_RECORD, body: record })
  })

  it('rounds 0x19 energy half up from four decimals to tenths', () => {
    const current = startCharging(state({ pileType: 'DC' }), 'DC')
    const now = at(33_000)
    const snapshot = meteredSnapshot(current, now)
    snapshot.totalEnergy4 = 1_500n
    snapshot.totalLossEnergy4 = 1_575n
    snapshot.totalAmount4 = 1_890n
    snapshot.meterEnd4 = snapshot.meterStart4 + 1_500n
    snapshot.buckets.sharp.energy4 = 1_500n
    snapshot.buckets.sharp.lossEnergy4 = 1_575n
    snapshot.buckets.sharp.amount4 = 1_890n
    const stopped = reduceGun(current, {
      type: 'stopCharging',
      now,
      cause: 'local-stop',
      snapshot,
    })
    expect(messages(stopped.effects).find((message) => message.type === 0x19)?.body).toMatchObject({
      chargedMinutes: 1,
      outputEnergyTenths: 2,
    })
    expect(messages(stopped.effects).find((message) => message.type === 0x13)?.body).toMatchObject({
      chargedMinutes: 1,
    })
  })

  it('isolates the persisted bill from the mutable 0x3B send payload', () => {
    const charging = startCharging(state())
    const now = at(4_000)
    const stopped = reduceGun(charging, {
      type: 'localStop',
      now,
      snapshot: meteredSnapshot(charging, now),
    })
    const persisted = stopped.effects.find(
      (effect) => effect.type === 'persistBill',
    )?.bill.record
    const outbound = messages(stopped.effects).find(
      (message) => message.type === MessageType.TRANSACTION_RECORD,
    )?.body
    expect(persisted).toBeDefined()
    expect(outbound).toBeDefined()
    expect(outbound).not.toBe(persisted)
    expect(outbound?.sharp).not.toBe(persisted?.sharp)
    expect(outbound?.transactionId).not.toBe(persisted?.transactionId)
    expect(outbound?.startTime).not.toBe(persisted?.startTime)

    if (!outbound || !persisted) throw new Error('missing settlement records')
    const persistedStartTime = persisted.startTime.getTime()
    outbound.sharp.energyTenThousandths = 999n
    outbound.transactionId[0] = 0xff
    outbound.startTime.setTime(0)
    expect(persisted.sharp.energyTenThousandths).toBe(10_000n)
    expect(persisted.transactionId[0]).toBe(TRANSACTION[0])
    expect(persisted.startTime.getTime()).toBe(persistedStartTime)

    persisted.peak.amountTenThousandths = 888n
    persisted.physicalCard[0] = 0xee
    persisted.endTime.setTime(1)
    expect(outbound.peak.amountTenThousandths).toBe(0n)
    expect(outbound.physicalCard[0]).toBe(PHYSICAL_CARD[0])
    expect(outbound.endTime.getTime()).not.toBe(1)
  })

  it('unplugging an active order preserves gun home state while stopping it', () => {
    const charging = startCharging(
      reduceGun(state(), { type: 'takeGun', now: at(1) }).state,
    )
    const now = at(4_000)
    const transition = reduceGun(charging, {
      type: 'unplug',
      now,
      snapshot: meteredSnapshot(charging, now),
    })
    expect(transition.state).toMatchObject({ atHome: false, pluggedIn: false, phase: 'idle' })
    expect(transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record.stopReason).toBe(0x6b)
  })

  it('module fault command stops the active order and remains until cleared', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const now = at(4_000)
    const transition = reduceGun(charging, {
      type: 'setFault',
      now,
      fault: 'module-fault',
      snapshot: meteredSnapshot(charging, now),
    })
    expect(transition.state).toMatchObject({
      phase: 'idle',
      fault: 'module-fault',
      lastStopReason: 0x71,
    })
    expect(messages(transition.effects).map((message) => message.type)).toEqual([
      0x21,
      0x19,
      0x13,
      0x3b,
    ])
  })

  it.each([
    [OTHER_PILE, GUN],
    [PILE, OTHER_GUN],
  ] as const)('rejects 0x36 for a wrong pile or gun with reason 1', (pileCode, gunCode) => {
    const transition = reduceGun(state(), {
      type: 'remoteStop',
      now: at(1_000),
      request: { pileCode, gunCode },
    })
    expect(messages(transition.effects)[0]?.body).toMatchObject({
      result: 0,
      failureReason: 1,
    })
  })

  it('rejects 0x36 for an idle gun with not-charging reason 2', () => {
    const transition = reduceGun(state(), {
      type: 'remoteStop',
      now: at(1_000),
      request: { pileCode: PILE, gunCode: GUN },
    })
    expect(transition.state.phase).toBe('idle')
    expect(messages(transition.effects)).toEqual([
      {
        type: MessageType.REMOTE_STOP_RESPONSE,
        body: { pileCode: PILE, gunCode: GUN, result: 0, failureReason: 2 },
      },
    ])
    expect(transition.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
  })

  it('answers successful 0x35 before platform stop settlement', () => {
    const charging = startCharging(state())
    const now = at(4_000)
    const transition = reduceGun(charging, {
      type: 'remoteStop',
      now,
      request: { pileCode: PILE, gunCode: GUN },
      snapshot: meteredSnapshot(charging, now),
    })
    expect(messages(transition.effects).map((message) => message.type)).toEqual([
      MessageType.REMOTE_STOP_RESPONSE,
      MessageType.REALTIME_DATA,
      MessageType.TRANSACTION_RECORD,
    ])
    expect(messages(transition.effects)[0]?.body).toMatchObject({
      result: 1,
      failureReason: 0,
    })
    expect(transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record.stopReason).toBe(0x40)
  })

  it('replays only a successful 0x35 for a platform-stop retry while settlement is pending', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const first = reduceGun(charging, {
      type: 'remoteStop',
      now: at(10_000),
      request: { pileCode: PILE, gunCode: GUN },
    })
    const retry = reduceGun(first.state, {
      type: 'remoteStop',
      now: at(10_001),
      request: { pileCode: PILE, gunCode: GUN },
    })
    expect(retry.state).toEqual(first.state)
    expect(retry.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(retry.effects.some((effect) => effect.type === 'schedule')).toBe(false)
    expect(messages(retry.effects)).toEqual([
      {
        type: MessageType.REMOTE_STOP_RESPONSE,
        body: { pileCode: PILE, gunCode: GUN, result: 1, failureReason: 0 },
      },
    ])
    const recent = first.state.recentRemoteStop
    if (!recent) throw new Error('missing recent remote stop')
    recent.transactionId[0] = 0xff
    expect(first.state.startAttempt?.transactionId[0]).toBe(TRANSACTION[0])
    expect(first.previousState.startAttempt?.transactionId[0]).toBe(TRANSACTION[0])
  })

  it('replays successful 0x35 after immediate settlement without another bill', () => {
    const charging = startCharging(state())
    const stopped = reduceGun(charging, {
      type: 'remoteStop',
      now: at(10_000),
      request: { pileCode: PILE, gunCode: GUN },
      snapshot: meteredSnapshot(charging, at(10_000)),
    })
    const retry = reduceGun(stopped.state, {
      type: 'remoteStop',
      now: at(10_001),
      request: { pileCode: PILE, gunCode: GUN },
    })
    expect(retry.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(messages(retry.effects)).toEqual([
      {
        type: MessageType.REMOTE_STOP_RESPONSE,
        body: { pileCode: PILE, gunCode: GUN, result: 1, failureReason: 0 },
      },
    ])
  })

  it('does not reuse an old platform-stop success for a new charging session', () => {
    const firstCharging = startCharging(state())
    const idle = reduceGun(firstCharging, {
      type: 'remoteStop',
      now: at(10_000),
      request: { pileCode: PILE, gunCode: GUN },
      snapshot: meteredSnapshot(firstCharging, at(10_000)),
    }).state
    const starting = reduceGun(idle, {
      type: 'remoteStart',
      now: at(11_000),
      request: remoteRequest({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
    }).state
    const charging = reduceGun(starting, {
      type: 'enterCharging',
      now: at(12_000),
    }).state
    const stopped = reduceGun(charging, {
      type: 'remoteStop',
      now: at(13_000),
      request: { pileCode: PILE, gunCode: GUN },
    })
    expect(stopped.state.phase).toBe('settlement-pending')
    expect(stopped.state.startAttempt?.transactionId).toEqual(OTHER_TRANSACTION)
    expect(messages(stopped.effects).map((message) => message.type)).toEqual([
      MessageType.REMOTE_STOP_RESPONSE,
      MessageType.REALTIME_DATA,
    ])
  })
})

describe('billing snapshot invariants', () => {
  it.each([
    'start-time',
    'meter-start',
    'bucket-price',
    'negative-bucket',
    'bucket-total',
    'meter-equation',
    'soc-regression',
    'wrong-now',
  ] as const)('rejects an invalid meter snapshot: %s', (kind) => {
    const charging = startCharging(state())
    const now = at(10_000)
    const valid = meteredSnapshot(charging, now)
    const snapshot: BillingSnapshot = {
      ...valid,
      startTime: new Date(valid.startTime),
      endTime: new Date(valid.endTime),
      buckets: {
        sharp: { ...valid.buckets.sharp },
        peak: { ...valid.buckets.peak },
        flat: { ...valid.buckets.flat },
        valley: { ...valid.buckets.valley },
      },
    }
    if (kind === 'start-time') snapshot.startTime.setTime(snapshot.startTime.getTime() + 1)
    if (kind === 'meter-start') snapshot.meterStart4 += 1n
    if (kind === 'bucket-price') snapshot.buckets.sharp.price5 += 1n
    if (kind === 'negative-bucket') snapshot.buckets.sharp.energy4 = -1n
    if (kind === 'bucket-total') snapshot.totalAmount4 += 1n
    if (kind === 'meter-equation') snapshot.meterEnd4 += 1n
    if (kind === 'soc-regression') snapshot.socPercent = 19
    if (kind === 'wrong-now') snapshot.endTime.setTime(snapshot.endTime.getTime() - 1)

    const transition = reduceGun(charging, {
      type: 'meterSnapshot',
      now,
      snapshot,
    })
    expect(transition.accepted).toBe(false)
    expect(transition.state.startAttempt?.snapshot.totalEnergy4).toBe(0n)
  })

  it('rejects a snapshot that rolls cumulative values backward', () => {
    const charging = startCharging(state())
    const firstNow = at(10_000)
    const first = reduceGun(charging, {
      type: 'meterSnapshot',
      now: firstNow,
      snapshot: meteredSnapshot(charging, firstNow),
    }).state
    const secondNow = at(11_000)
    const regressed = meteredSnapshot(first, secondNow)
    regressed.buckets.sharp.energy4 -= 1n
    regressed.totalEnergy4 -= 1n
    regressed.meterEnd4 -= 1n
    expect(
      reduceGun(first, {
        type: 'meterSnapshot',
        now: secondNow,
        snapshot: regressed,
      }).accepted,
    ).toBe(false)
  })

  it('requires a same-now final snapshot before settlement completes', () => {
    const charging = startCharging(state())
    const now = at(10_000)
    const pending = reduceGun(charging, { type: 'localStop', now })
    expect(pending.accepted).toBe(true)
    expect(pending.state.phase).toBe('settlement-pending')
    expect(pending.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    const snapshot = meteredSnapshot(charging, now)
    const stopped = reduceGun(charging, {
      type: 'localStop',
      now,
      snapshot,
    })
    expect(stopped.accepted).toBe(true)
    expect(stopped.effects.find((effect) => effect.type === 'persistBill')?.bill.record).toMatchObject({
      endTime: snapshot.endTime,
      totalEnergyTenThousandths: snapshot.totalEnergy4,
    })
  })
})

describe('transition ownership', () => {
  it('owns the auth command, state, and 0x31 effect independently', () => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
    const request = authRequest('card')
    const transition = reduceGun(plugged, {
      type: 'beginAuthorization',
      now: at(1_000),
      method: 'card',
      request,
    })
    const stored = transition.state.authAttempt?.request
    const outbound = messages(transition.effects).find(
      (message) => message.type === MessageType.PILE_START_REQUEST,
    )?.body
    expect(stored).toBeDefined()
    expect(outbound).toBeDefined()
    expect(stored).not.toBe(outbound)
    expect(stored?.physicalCard).not.toBe(outbound?.physicalCard)

    request.physicalCard[0] = 0xaa
    expect(stored?.physicalCard[0]).toBe(PHYSICAL_CARD[0])
    if (!stored || !outbound) throw new Error('missing auth ownership values')
    stored.physicalCard[1] = 0xbb
    expect(outbound.physicalCard[1]).toBe(PHYSICAL_CARD[1])
    outbound.passwordMd5[0] = 0xcc
    expect(stored.passwordMd5[0]).toBe(0)
  })

  it('does not share mutable DC profile or active attempt across transition states', () => {
    const initial = state({ pileType: 'DC' })
    const physical = reduceGun(initial, { type: 'takeGun', now: at(1) })
    expect(physical.previousState).not.toBe(initial)
    expect(physical.previousState.dcProfile).not.toBe(physical.state.dcProfile)
    if (!physical.state.dcProfile || !physical.previousState.dcProfile)
      throw new Error('missing DC profile')
    physical.state.dcProfile.handshake.bmsProtocolVersion[0] = 0xff
    expect(physical.previousState.dcProfile.handshake.bmsProtocolVersion[0]).toBe(1)
    expect(initial.dcProfile?.handshake.bmsProtocolVersion[0]).toBe(1)

    const charging = startCharging(state())
    const transition = reduceGun(charging, { type: 'takeGun', now: at(4_000) })
    expect(transition.previousState.startAttempt).not.toBe(
      transition.state.startAttempt,
    )
    const nextAttempt = transition.state.startAttempt
    const oldAttempt = transition.previousState.startAttempt
    if (!nextAttempt || !oldAttempt) throw new Error('missing attempts')
    nextAttempt.transactionId[0] = 0xee
    nextAttempt.snapshot.startTime.setTime(0)
    nextAttempt.snapshot.buckets.sharp.energy4 = 999n
    expect(oldAttempt.transactionId[0]).toBe(TRANSACTION[0])
    expect(oldAttempt.snapshot.startTime.getTime()).not.toBe(0)
    expect(oldAttempt.snapshot.buckets.sharp.energy4).toBe(0n)
    expect(charging.startAttempt?.transactionId[0]).toBe(TRANSACTION[0])
  })

  it('does not share transaction buffers between DC send effects', () => {
    let current = state({ pileType: 'DC' })
    current = reduceGun(current, { type: 'plugIn', now: at(100) }).state
    current = reduceGun(current, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    }).state
    const entered = reduceGun(current, {
      type: 'enterCharging',
      now: at(2_000),
    })
    const handshake = messages(entered.effects).find(
      (message) => message.type === MessageType.BMS_HANDSHAKE,
    )?.body
    const parameters = messages(entered.effects).find(
      (message) => message.type === MessageType.BMS_PARAMETERS,
    )?.body
    if (!handshake || !parameters) throw new Error('missing DC start effects')
    expect(handshake.transactionId).not.toBe(parameters.transactionId)
    handshake.transactionId[0] = 0xdd
    expect(parameters.transactionId[0]).toBe(TRANSACTION[0])
    expect(entered.state.startAttempt?.transactionId[0]).toBe(TRANSACTION[0])
  })
})

describe('DC protocol boundaries', () => {
  it('rejects a DC profile that existing codecs cannot encode', () => {
    expect(() =>
      state({
        pileType: 'DC',
        dcProfile: {
          ...DC_PROFILE,
          handshake: { ...DC_PROFILE.handshake, manufacturer: '中文' },
        },
      }),
    ).toThrow()
  })

  it.each([
    [600, 10_000_000n],
    [601, 10_000_500n],
  ] as const)('saturates DC duration %i and energy %s at protocol maxima', (minutes, energy4) => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const startSystemTime = charging.startAttempt?.createdAt
    if (startSystemTime === undefined) throw new Error('missing start time')
    const now = startSystemTime + minutes * 60_000
    const snapshot = meteredSnapshot(charging, now)
    snapshot.totalEnergy4 = energy4
    snapshot.totalLossEnergy4 = (energy4 * 105n) / 100n
    snapshot.totalAmount4 = (energy4 * 126n) / 100n
    snapshot.meterEnd4 = snapshot.meterStart4 + snapshot.totalEnergy4
    snapshot.buckets.sharp.energy4 = energy4
    snapshot.buckets.sharp.lossEnergy4 = snapshot.totalLossEnergy4
    snapshot.buckets.sharp.amount4 = snapshot.totalAmount4
    const stopped = reduceGun(charging, {
      type: 'localStop',
      now,
      snapshot,
    })
    const end = messages(stopped.effects).find(
      (message) => message.type === MessageType.BMS_CHARGING_END,
    )?.body
    const realtime = messages(stopped.effects).find(
      (message) => message.type === MessageType.REALTIME_DATA,
    )?.body
    expect(end).toMatchObject({ chargedMinutes: 600, outputEnergyTenths: 10_000 })
    expect(realtime).toMatchObject({ chargedMinutes: 600 })
  })

  it('stops safely but defers settlement for an extreme bigint snapshot', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const now = at(10_000)
    const snapshot = meteredSnapshot(charging, now)
    const extreme = BigInt(Number.MAX_SAFE_INTEGER) + 1n
    snapshot.totalEnergy4 = extreme
    snapshot.meterEnd4 = snapshot.meterStart4 + extreme
    snapshot.buckets.sharp.energy4 = extreme
    const stopped = reduceGun(charging, {
      type: 'localStop',
      now,
      snapshot,
    })
    expect(stopped.accepted).toBe(true)
    expect(stopped.state.phase).toBe('settlement-pending')
    expect(messages(stopped.effects).map((message) => message.type)).toEqual([
      MessageType.CHARGER_STOP,
      MessageType.REALTIME_DATA,
    ])
  })

  it('encodes every produced send effect with the registered real codec', () => {
    let current = state({ pileType: 'DC' })
    current = reduceGun(current, { type: 'plugIn', now: at(100) }).state
    const remote = reduceGun(current, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    })
    const entered = reduceGun(remote.state, {
      type: 'enterCharging',
      now: at(2_000),
    })
    const stopNow = at(10_000)
    const stopped = reduceGun(entered.state, {
      type: 'localStop',
      now: stopNow,
      snapshot: meteredSnapshot(entered.state, stopNow),
    })
    for (const message of messages([
      ...remote.effects,
      ...entered.effects,
      ...stopped.effects,
    ])) {
      const codec = codecMap[message.type] as {
        encode(value: unknown): Buffer
      }
      expect(() => codec.encode(message.body)).not.toThrow()
    }
  })
})

describe('safe stop settlement handoff', () => {
  it.each([
    ['unplug', { type: 'unplug', now: at(10_000) }, { pluggedIn: false }],
    [
      'fault',
      { type: 'setFault', now: at(10_000), fault: 'module-fault' },
      { fault: 'module-fault' },
    ],
    [
      'emergency stop',
      { type: 'emergencyStop', now: at(10_000) },
      { emergencyStopped: true },
    ],
  ] as const)('%s leaves charging before a final snapshot exists', (_name, command, fact) => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const stopped = reduceGun(charging, command)
    expect(stopped.accepted).toBe(true)
    expect(stopped.state).toMatchObject({
      phase: 'settlement-pending',
      ...fact,
      pendingStop: { requestedAt: at(10_000), settlementAt: at(10_000) },
    })
    expect(stopped.state.startAttempt).toBeDefined()
    expect(stopped.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(messages(stopped.effects).map((message) => message.type)).toEqual([
      MessageType.CHARGER_STOP,
      MessageType.REALTIME_DATA,
    ])
    expect(scheduled(stopped.effects, 'settlement-deadline')).toMatchObject({
      dueAt: at(40_000),
    })
    expect(stopped.effects).toContainEqual(
      expect.objectContaining({
        type: 'event',
        event: expect.objectContaining({ kind: 'settlement-pending' }),
      }),
    )
  })

  it('preserves a remote stop success while waiting for its final snapshot', () => {
    const charging = startCharging(state())
    const requestedAt = at(10_000)
    const pending = reduceGun(charging, {
      type: 'remoteStop',
      now: requestedAt,
      request: { pileCode: PILE, gunCode: GUN },
    })
    expect(pending.accepted).toBe(true)
    expect(pending.state.phase).toBe('settlement-pending')
    expect(messages(pending.effects)).toContainEqual({
      type: MessageType.REMOTE_STOP_RESPONSE,
      body: { pileCode: PILE, gunCode: GUN, result: 1, failureReason: 0 },
    })
    expect(messages(pending.effects).map((message) => message.type)).toEqual([
      MessageType.REMOTE_STOP_RESPONSE,
      MessageType.REALTIME_DATA,
    ])
    const finalized = reduceGun(pending.state, {
      type: 'finalizeSettlement',
      now: requestedAt + 1,
      snapshot: meteredSnapshot(pending.state, requestedAt),
    })
    expect(messages(finalized.effects).map((message) => message.type)).toEqual([
      MessageType.REALTIME_DATA,
      MessageType.TRANSACTION_RECORD,
    ])
    expect(messages(finalized.effects)[0]?.body).toMatchObject({
      energyTenThousandths: 10_000n,
      lossEnergyTenThousandths: 10_500n,
      amountTenThousandths: 12_600n,
    })
    expect(finalized.effects).toContainEqual(
      expect.objectContaining({ type: 'cancel', timer: 'settlement-deadline' }),
    )
    expect(finalized.previousState).toEqual(pending.state)
    expect(finalized.previousState).not.toBe(pending.state)
  })

  it('sends each DC stop-stage frame once across a pending remote settlement', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const requestedAt = at(10_000)
    const pending = reduceGun(charging, {
      type: 'remoteStop',
      now: requestedAt,
      request: { pileCode: PILE, gunCode: GUN },
    })
    expect(messages(pending.effects).map((message) => message.type)).toEqual([
      MessageType.REMOTE_STOP_RESPONSE,
      MessageType.CHARGER_STOP,
      MessageType.REALTIME_DATA,
    ])
    const finalized = reduceGun(pending.state, {
      type: 'finalizeSettlement',
      now: requestedAt + 1,
      snapshot: meteredSnapshot(pending.state, requestedAt),
    })
    expect(messages(finalized.effects).map((message) => message.type)).toEqual([
      MessageType.BMS_CHARGING_END,
      MessageType.REALTIME_DATA,
      MessageType.TRANSACTION_RECORD,
    ])
  })

  it('rejects a bad stop snapshot without rolling back the stop and settles exactly once later', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const requestedAt = at(10_000)
    const invalid = meteredSnapshot(charging, requestedAt)
    invalid.endTime.setTime(invalid.endTime.getTime() - 1)
    const pending = reduceGun(charging, {
      type: 'localStop',
      now: requestedAt,
      snapshot: invalid,
    })
    expect(pending.accepted).toBe(true)
    expect(pending.state.phase).toBe('settlement-pending')
    expect(pending.effects.some((effect) => effect.type === 'persistBill')).toBe(false)

    const finalSnapshot = meteredSnapshot(pending.state, requestedAt)
    const finalized = reduceGun(pending.state, {
      type: 'finalizeSettlement',
      now: requestedAt + 5_000,
      snapshot: finalSnapshot,
    } as GunCommand)
    expect(finalized.accepted).toBe(true)
    expect(finalized.state.phase).toBe('idle')
    expect(finalized.effects.filter((effect) => effect.type === 'persistBill')).toHaveLength(1)
    expect(messages(finalized.effects).map((message) => message.type)).toEqual([
      MessageType.BMS_CHARGING_END,
      MessageType.REALTIME_DATA,
      MessageType.TRANSACTION_RECORD,
    ])
    expect(messages(finalized.effects)[0]?.body).toMatchObject({
      stopSocPercent: 75,
      outputEnergyTenths: 10,
    })
    expect(
      finalized.effects.find((effect) => effect.type === 'persistBill')?.bill.record,
    ).toMatchObject({
      totalEnergyTenThousandths: 10_000n,
      totalAmountTenThousandths: 12_600n,
    })
    expect(
      reduceGun(finalized.state, {
        type: 'finalizeSettlement',
        now: requestedAt + 6_000,
        snapshot: finalSnapshot,
      } as GunCommand).accepted,
    ).toBe(false)
  })

  it('closes with the last trusted snapshot at the exact 30-second deadline', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const requestedAt = at(10_000)
    const pending = reduceGun(charging, { type: 'localStop', now: requestedAt })
    const deadline = scheduled(pending.effects, 'settlement-deadline')
    const richer = meteredSnapshot(pending.state, requestedAt)
    const finalized = reduceGun(pending.state, {
      type: 'finalizeSettlement',
      now: deadline.dueAt,
      snapshot: richer,
    })
    const bill = finalized.effects.find((effect) => effect.type === 'persistBill')
    expect(finalized.state.phase).toBe('idle')
    expect(bill?.bill.record).toMatchObject({
      endTime: new Date(requestedAt + 28_800_000),
      totalEnergyTenThousandths: 0n,
      totalAmountTenThousandths: 0n,
    })
    expect(messages(finalized.effects).map((message) => message.type)).toEqual([
      MessageType.BMS_CHARGING_END,
      MessageType.REALTIME_DATA,
      MessageType.TRANSACTION_RECORD,
    ])
    expect(messages(finalized.effects)[0]?.body).toMatchObject({
      stopSocPercent: 20,
      outputEnergyTenths: 0,
    })
    expect(messages(finalized.effects)[1]?.body).toMatchObject({
      energyTenThousandths: 0n,
      lossEnergyTenThousandths: 0n,
      amountTenThousandths: 0n,
    })
  })

  it('sends an AC final realtime snapshot before the fallback bill', () => {
    const charging = startCharging(state())
    const pending = reduceGun(charging, { type: 'localStop', now: at(10_000) })
    expect(messages(pending.effects).map((message) => message.type)).toEqual([
      MessageType.REALTIME_DATA,
    ])
    const finalized = reduceGun(
      pending.state,
      fireTimer(pending.state, 'settlement-deadline'),
    )
    expect(messages(finalized.effects).map((message) => message.type)).toEqual([
      MessageType.REALTIME_DATA,
      MessageType.TRANSACTION_RECORD,
    ])
    expect(messages(finalized.effects)[0]?.body).toMatchObject({
      energyTenThousandths: 0n,
      lossEnergyTenThousandths: 0n,
      amountTenThousandths: 0n,
    })
  })

  it('rejects early, stale, and repeated settlement deadline callbacks', () => {
    const charging = startCharging(state())
    const first = reduceGun(charging, { type: 'localStop', now: at(10_000) })
    const registration = first.state.timers['settlement-deadline']
    if (!registration) throw new Error('missing settlement deadline registration')
    expect(
      reduceGun(first.state, {
        type: 'timerFired',
        ...registration,
        now: registration.dueAt - 1,
      }).accepted,
    ).toBe(false)
    expect(
      reduceGun(first.state, {
        type: 'timerFired',
        ...registration,
        token: registration.token + 1,
        now: registration.dueAt,
      }).accepted,
    ).toBe(false)
    const settled = reduceGun(
      first.state,
      fireTimer(first.state, 'settlement-deadline'),
    )
    expect(settled.effects.filter((effect) => effect.type === 'persistBill')).toHaveLength(1)
    expect(
      reduceGun(settled.state, {
        type: 'timerFired',
        ...registration,
        now: registration.dueAt + 1,
      }).accepted,
    ).toBe(false)
  })

  it.each(['unplug', 'localStop', 'remoteStop'] as const)(
    'clamps reverse-time %s settlement to the last trusted snapshot',
    (kind) => {
      const initial = startCharging(state())
      const snapshotAt = at(8_000)
      const charging = reduceGun(initial, {
        type: 'meterSnapshot',
        now: snapshotAt,
        snapshot: meteredSnapshot(initial, snapshotAt),
      }).state
      const command: GunCommand =
        kind === 'unplug'
          ? { type: 'unplug', now: at(1_000) }
          : kind === 'localStop'
            ? { type: 'localStop', now: at(1_000) }
            : {
                type: 'remoteStop',
                now: at(1_000),
                request: { pileCode: PILE, gunCode: GUN },
              }
      const pending = reduceGun(charging, command)
      expect(pending.accepted).toBe(true)
      expect(pending.state.pendingStop).toEqual({
        cause:
          kind === 'unplug'
            ? 'unplugged'
            : kind === 'localStop'
              ? 'local-stop'
              : 'platform-stop',
        requestedAt: at(1_000),
        settlementAt: snapshotAt,
      })
      expect(scheduled(pending.effects, 'settlement-deadline').dueAt).toBe(at(38_000))
      const finalized = reduceGun(pending.state, {
        type: 'finalizeSettlement',
        now: at(9_000),
        snapshot: meteredSnapshot(pending.state, snapshotAt),
      })
      expect(finalized.accepted).toBe(true)
      expect(finalized.state.phase).toBe('idle')
      expect(
        finalized.effects.find((effect) => effect.type === 'persistBill')?.bill.record.endTime,
      ).toEqual(new Date(snapshotAt + 28_800_000))
    },
  )
})

describe('deadline success races', () => {
  it('times out plug-in at the unplugged-window deadline', () => {
    const waiting = reduceGun(state(), {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    }).state
    const deadline = waiting.timers['unplugged-window']?.dueAt
    if (deadline === undefined) throw new Error('missing unplugged deadline')
    const transition = reduceGun(waiting, { type: 'plugIn', now: deadline })
    expect(transition.state).toMatchObject({ phase: 'idle', pluggedIn: true })
    expect(transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record.stopReason).toBe(0x4b)
    expect(messages(transition.effects).some((message) => message.type === MessageType.REMOTE_START_RESPONSE && message.body.result === 1)).toBe(false)
  })

  it('times out authorization success at the auth deadline', () => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
    const waiting = reduceGun(plugged, {
      type: 'beginAuthorization',
      now: at(1_000),
      method: 'card',
      request: authRequest('card'),
    }).state
    const deadline = waiting.timers['auth-deadline']?.dueAt
    if (deadline === undefined) throw new Error('missing auth deadline')
    const transition = reduceGun(
      waiting,
      authorizationCommand(waiting, deadline, authResponse()),
    )
    expect(transition.state.phase).toBe('idle')
    expect(transition.state.startAttempt).toBeUndefined()
    expect(transition.effects).toContainEqual(
      expect.objectContaining({
        type: 'event',
        event: expect.objectContaining({ kind: 'authorization-timeout' }),
      }),
    )
  })

  it('times out enter-charging at the startup deadline', () => {
    const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
    const starting = reduceGun(plugged, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    }).state
    const deadline = starting.timers['startup-deadline']?.dueAt
    if (deadline === undefined) throw new Error('missing startup deadline')
    const transition = reduceGun(starting, { type: 'enterCharging', now: deadline })
    expect(transition.state.phase).toBe('idle')
    expect(transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record.stopReason).toBe(0x65)
  })

  it.each(['plugIn', 'authorizationResponse', 'enterCharging'] as const)(
    'atomically rejects %s before its attempt creation time',
    (kind) => {
      const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
      const active =
        kind === 'plugIn'
          ? reduceGun(state(), {
              type: 'remoteStart',
              now: at(1_000),
              request: remoteRequest(),
            }).state
          : kind === 'authorizationResponse'
            ? reduceGun(plugged, {
                type: 'beginAuthorization',
                now: at(1_000),
                method: 'card',
                request: authRequest('card'),
              }).state
            : reduceGun(plugged, {
                type: 'remoteStart',
                now: at(1_000),
                request: remoteRequest(),
              }).state
      const command: GunCommand =
        kind === 'plugIn'
          ? { type: 'plugIn', now: at(999) }
          : kind === 'authorizationResponse'
            ? authorizationCommand(active, at(999), authResponse())
            : { type: 'enterCharging', now: at(999) }
      const transition = reduceGun(active, command)
      expect(transition.accepted).toBe(false)
      expect(transition.state).toEqual(transition.previousState)
      expect(transition.effects).toEqual([])
    },
  )
})

describe('billing snapshot economic invariants', () => {
  function boundaryCharging(initial: GunState): GunState {
    const plugged = reduceGun(initial, { type: 'plugIn', now: at(100) }).state
    const starting = reduceGun(plugged, {
      type: 'remoteStart',
      now: at(1_000),
      request: remoteRequest(),
    }).state
    return reduceGun(starting, { type: 'enterCharging', now: at(1_001) }).state
  }

  it('accepts a BillingEngine half-up boundary with energy4=0 and amount4=1', () => {
    const charging = boundaryCharging(state())
    const snapshot = engineSnapshot(charging, at(1_002), 142_858n)
    expect(snapshot.buckets.sharp).toMatchObject({
      energy4: 0n,
      lossEnergy4: 0n,
      amount4: 1n,
    })
    expect(
      reduceGun(charging, {
        type: 'meterSnapshot',
        now: at(1_002),
        snapshot,
      }).accepted,
    ).toBe(true)
  })

  it.each(['loss', 'amount'] as const)(
    'rejects %s inflation beyond the frozen model half-up result',
    (kind) => {
      const model =
        kind === 'loss'
          ? { ...MODEL, lossPercent: createLossPercent(0) }
          : MODEL
      const charging = boundaryCharging(state({ billingModel: model }))
      const snapshot = engineSnapshot(
        charging,
        at(1_002),
        kind === 'loss' ? 360_000n : 142_858n,
      )
      if (kind === 'loss') {
        snapshot.buckets.sharp.lossEnergy4 += 1n
        snapshot.totalLossEnergy4 += 1n
      } else {
        snapshot.buckets.sharp.amount4 += 1n
        snapshot.totalAmount4 += 1n
      }
      expect(
        reduceGun(charging, {
          type: 'meterSnapshot',
          now: at(1_002),
          snapshot,
        }).accepted,
      ).toBe(false)
    },
  )

  it.each(['amount-without-energy', 'loss-below-energy', 'amount-at-zero-price'] as const)(
    'rejects %s',
    (kind) => {
      const charging = startCharging(
        state(
          kind === 'amount-at-zero-price'
            ? {
                billingModel: {
                  ...MODEL,
                  sharpElectricityRate: createRawRate(0n),
                  sharpServiceRate: createRawRate(0n),
                },
              }
            : {},
        ),
      )
      const now = at(10_000)
      const snapshot = meteredSnapshot(charging, now)
      if (kind === 'amount-without-energy') {
        snapshot.buckets.sharp.energy4 = 0n
        snapshot.buckets.sharp.lossEnergy4 = 0n
        snapshot.totalEnergy4 = 0n
        snapshot.totalLossEnergy4 = 0n
        snapshot.meterEnd4 = snapshot.meterStart4
      }
      if (kind === 'loss-below-energy') {
        snapshot.buckets.sharp.lossEnergy4 = snapshot.buckets.sharp.energy4 - 1n
        snapshot.totalLossEnergy4 = snapshot.buckets.sharp.lossEnergy4
      }
      if (kind === 'amount-at-zero-price') {
        expect(snapshot.buckets.sharp.price5).toBe(0n)
      }
      expect(
        reduceGun(charging, { type: 'meterSnapshot', now, snapshot }).accepted,
      ).toBe(false)
    },
  )
})

describe('duplicate transaction identity', () => {
  it('rejects a remote duplicate whose frozen request fields conflict', () => {
    const charging = startCharging(state())
    const duplicate = reduceGun(charging, {
      type: 'remoteStart',
      now: at(4_000),
      request: remoteRequest({ balance: 100_001n }),
    })
    expect(messages(duplicate.effects)).toContainEqual({
      type: MessageType.REMOTE_START_RESPONSE,
      body: expect.objectContaining({ result: 0, failureReason: 2 }),
    })
    expect(duplicate.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(duplicate.effects).toContainEqual(
      expect.objectContaining({
        type: 'event',
        event: expect.objectContaining({ kind: 'transaction-conflict' }),
      }),
    )
  })

  it.each(['card', 'vin'] as const)(
    'does not treat a remote %s transaction collision as idempotent success',
    (method) => {
      const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
      const waiting = reduceGun(plugged, {
        type: 'beginAuthorization',
        now: at(1_000),
        method,
        request: authRequest(method),
      }).state
      const starting = reduceGun(
        waiting,
        authorizationCommand(waiting, at(2_000), authResponse()),
      ).state
      const duplicate = reduceGun(starting, {
        type: 'remoteStart',
        now: at(3_000),
        request: remoteRequest(),
      })
      expect(messages(duplicate.effects)).toContainEqual({
        type: MessageType.REMOTE_START_RESPONSE,
        body: expect.objectContaining({ result: 0, failureReason: 2 }),
      })
      expect(duplicate.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
      expect(duplicate.effects).toContainEqual(
        expect.objectContaining({
          type: 'event',
          event: expect.objectContaining({ kind: 'transaction-conflict' }),
        }),
      )
    },
  )

  it('replays the exact prior remote response after the order has settled', () => {
    const charging = startCharging(state())
    const stopped = reduceGun(charging, {
      type: 'localStop',
      now: at(10_000),
      snapshot: meteredSnapshot(charging, at(10_000)),
    }).state
    const duplicate = reduceGun(stopped, {
      type: 'remoteStart',
      now: at(11_000),
      request: remoteRequest(),
    })
    expect(stopped.transactionLedger).toContainEqual({
      transactionId: TRANSACTION,
      source: 'remote',
      remoteRequest: {
        logicalCard: LOGICAL_CARD,
        physicalCard: PHYSICAL_CARD,
        balance: 100_000n,
      },
      remoteResponse: { result: 1, failureReason: 0 },
    })
    expect(duplicate.state.phase).toBe('idle')
    expect(duplicate.state.startAttempt).toBeUndefined()
    expect(duplicate.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(duplicate.effects.some((effect) => effect.type === 'schedule')).toBe(false)
    expect(messages(duplicate.effects)).toEqual([
      {
        type: MessageType.REMOTE_START_RESPONSE,
        body: expect.objectContaining({ result: 1, failureReason: 0 }),
      },
    ])
  })

  it.each(['immediate-failure', 'unplugged-timeout', 'startup-timeout'] as const)(
    'does not create another bill for a remote %s replay',
    (kind) => {
      let current = state({
        unpluggedStartPolicy:
          kind === 'immediate-failure'
            ? 'STRICT_IMMEDIATE_FAILURE'
            : 'V16_WAIT_60_SECONDS',
      })
      if (kind === 'startup-timeout') {
        current = reduceGun(current, { type: 'plugIn', now: at(100) }).state
      }
      const first = reduceGun(current, {
        type: 'remoteStart',
        now: at(1_000),
        request: remoteRequest(),
      })
      const completed =
        kind === 'immediate-failure'
          ? first
          : reduceGun(
              first.state,
              fireTimer(
                first.state,
                kind === 'startup-timeout'
                  ? 'startup-deadline'
                  : 'unplugged-window',
              ),
            )
      const replay = reduceGun(completed.state, {
        type: 'remoteStart',
        now: at(100_000),
        request: remoteRequest(),
      })
      expect(replay.state.phase).toBe('idle')
      expect(replay.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
      expect(messages(replay.effects)).toEqual([
        {
          type: MessageType.REMOTE_START_RESPONSE,
          body: expect.objectContaining({
            result: kind === 'startup-timeout' ? 1 : 0,
            failureReason: kind === 'startup-timeout' ? 0 : 5,
          }),
        },
      ])
    },
  )

  it('does not repeat an already-charging failure bill', () => {
    const charging = startCharging(state())
    const request = remoteRequest({ transactionId: Buffer.from(OTHER_TRANSACTION) })
    const first = reduceGun(charging, { type: 'remoteStart', now: at(4_000), request })
    expect(first.effects.filter((effect) => effect.type === 'persistBill')).toHaveLength(1)
    const replay = reduceGun(first.state, { type: 'remoteStart', now: at(5_000), request })
    expect(replay.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(messages(replay.effects)).toEqual([
      {
        type: MessageType.REMOTE_START_RESPONSE,
        body: expect.objectContaining({ result: 0, failureReason: 2 }),
      },
    ])
  })

  it.each(['card', 'vin'] as const)(
    'rejects remote reuse after a completed %s transaction without a second bill',
    (method) => {
      const plugged = reduceGun(state(), { type: 'plugIn', now: at(100) }).state
      const waiting = reduceGun(plugged, {
        type: 'beginAuthorization',
        now: at(1_000),
        method,
        request: authRequest(method),
      }).state
      const starting = reduceGun(
        waiting,
        authorizationCommand(waiting, at(2_000), authResponse()),
      ).state
      const completed = reduceGun(starting, {
        type: 'startupFailed',
        now: at(3_000),
        failure: 'other',
      }).state
      const duplicate = reduceGun(completed, {
        type: 'remoteStart',
        now: at(4_000),
        request: remoteRequest(),
      })
      expect(duplicate.state.phase).toBe('idle')
      expect(duplicate.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
      expect(messages(duplicate.effects)).toContainEqual({
        type: MessageType.REMOTE_START_RESPONSE,
        body: expect.objectContaining({ result: 0, failureReason: 2 }),
      })
    },
  )

  it('rejects a card authorization response that reuses a settled remote transaction', () => {
    const charging = startCharging(state())
    const idle = reduceGun(charging, {
      type: 'localStop',
      now: at(10_000),
      snapshot: meteredSnapshot(charging, at(10_000)),
    }).state
    const waiting = reduceGun(idle, {
      type: 'beginAuthorization',
      now: at(11_000),
      method: 'card',
      request: authRequest('card'),
    }).state
    const collision = reduceGun(
      waiting,
      authorizationCommand(waiting, at(12_000), authResponse()),
    )
    expect(collision.state.phase).toBe('idle')
    expect(collision.state.startAttempt).toBeUndefined()
    expect(collision.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
    expect(collision.effects).toContainEqual(
      expect.objectContaining({
        type: 'event',
        event: expect.objectContaining({ kind: 'transaction-conflict' }),
      }),
    )
  })

  it('keeps a bounded FIFO ledger of recent transaction identities', () => {
    let current = state({ unpluggedStartPolicy: 'STRICT_IMMEDIATE_FAILURE' })
    for (let index = 0; index <= TRANSACTION_LEDGER_LIMIT; index += 1) {
      current = reduceGun(current, {
        type: 'remoteStart',
        now: at(1_000 + index),
        request: remoteRequest({ transactionId: transactionFromIndex(index) }),
      }).state
    }
    expect(current.transactionLedger).toHaveLength(TRANSACTION_LEDGER_LIMIT)
    expect(current.transactionLedger[0]?.transactionId).toEqual(transactionFromIndex(1))
    expect(current.transactionLedger.at(-1)?.transactionId).toEqual(
      transactionFromIndex(TRANSACTION_LEDGER_LIMIT),
    )
  })

  it.each(['charging', 'settlement-pending'] as const)(
    'does not evict the active remote identity while %s',
    (phase) => {
      let current = startCharging(state())
      if (phase === 'settlement-pending') {
        current = reduceGun(current, {
          type: 'localStop',
          now: at(4_000),
        }).state
      }
      for (let index = 0; index < TRANSACTION_LEDGER_LIMIT; index += 1) {
        current = reduceGun(current, {
          type: 'remoteStart',
          now: at(5_000 + index),
          request: remoteRequest({
            transactionId: transactionFromIndex(index + 1_000),
          }),
        }).state
      }
      expect(current.transactionLedger).toHaveLength(TRANSACTION_LEDGER_LIMIT)
      expect(
        current.transactionLedger.some((entry) =>
          entry.transactionId.equals(TRANSACTION),
        ),
      ).toBe(true)

      const replay = reduceGun(current, {
        type: 'remoteStart',
        now: at(6_000 + TRANSACTION_LEDGER_LIMIT),
        request: remoteRequest(),
      })
      expect(replay.state.phase).toBe(phase)
      expect(replay.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
      expect(messages(replay.effects)).toEqual([
        {
          type: MessageType.REMOTE_START_RESPONSE,
          body: expect.objectContaining({ result: 1, failureReason: 0 }),
        },
      ])

      const conflict = reduceGun(replay.state, {
        type: 'remoteStart',
        now: at(7_000 + TRANSACTION_LEDGER_LIMIT),
        request: remoteRequest({ balance: 100_001n }),
      })
      expect(conflict.effects.some((effect) => effect.type === 'persistBill')).toBe(false)
      expect(messages(conflict.effects)[0]).toMatchObject({
        type: MessageType.REMOTE_START_RESPONSE,
        body: { result: 0, failureReason: 2 },
      })
    },
  )
})
