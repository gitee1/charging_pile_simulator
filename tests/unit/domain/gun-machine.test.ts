import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import type { BillingSnapshot } from '../../../src/core/billing/engine'
import type { BillingModel } from '../../../src/core/billing/model'
import {
  createGunCode,
  createLogicalCard,
  createLossPercent,
  createModelCode,
  createPileCode,
  createRawRate,
  MessageType,
  type PileStartRequest,
  type PlatformStartResponse,
  type RemoteStartRequest,
} from '../../../src/core/protocol/messages'
import {
  createInitialGunState,
  GUN_STOP_REASON,
  reduceGun,
  type DcProtocolProfile,
  type GunEffect,
  type GunCommand,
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
const ZERO_SNAPSHOT: BillingSnapshot = {
  startTime: new Date('2026-07-15T04:00:00.000Z'),
  endTime: new Date('2026-07-15T04:00:00.000Z'),
  meterStart4: 12_000n,
  meterEnd4: 12_000n,
  totalEnergy4: 0n,
  totalLossEnergy4: 0n,
  totalAmount4: 0n,
  socPercent: 20,
  buckets: {
    sharp: { price5: 120_000n, energy4: 0n, lossEnergy4: 0n, amount4: 0n },
    peak: { price5: 100_000n, energy4: 0n, lossEnergy4: 0n, amount4: 0n },
    flat: { price5: 80_000n, energy4: 0n, lossEnergy4: 0n, amount4: 0n },
    valley: { price5: 60_000n, energy4: 0n, lossEnergy4: 0n, amount4: 0n },
  },
}
const CHARGED_SNAPSHOT: BillingSnapshot = {
  ...ZERO_SNAPSHOT,
  endTime: new Date('2026-07-15T04:15:00.000Z'),
  meterEnd4: 22_000n,
  totalEnergy4: 10_000n,
  totalLossEnergy4: 10_500n,
  totalAmount4: 12_600n,
  socPercent: 75,
  buckets: {
    sharp: { price5: 120_000n, energy4: 10_000n, lossEnergy4: 10_500n, amount4: 12_600n },
    peak: { price5: 100_000n, energy4: 0n, lossEnergy4: 0n, amount4: 0n },
    flat: { price5: 80_000n, energy4: 0n, lossEnergy4: 0n, amount4: 0n },
    valley: { price5: 60_000n, energy4: 0n, lossEnergy4: 0n, amount4: 0n },
  },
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

describe('physical gun state', () => {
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

  it('keeps take/return and plug/unplug as independent physical dimensions', () => {
    const taken = reduceGun(state(), { type: 'takeGun', now: at(1) }).state
    expect(taken).toMatchObject({ atHome: false, pluggedIn: false })
    const plugged = reduceGun(taken, { type: 'plugIn', now: at(2) }).state
    expect(plugged).toMatchObject({ atHome: false, pluggedIn: true })
    const returned = reduceGun(plugged, { type: 'returnGun', now: at(3) }).state
    expect(returned).toMatchObject({ atHome: true, pluggedIn: true })
    expect(reduceGun(returned, { type: 'unplug', now: at(4) }).state).toMatchObject({
      atHome: true,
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
    expect(transition.state).toBe(transition.previousState)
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
    expect(transition.effects).toContainEqual({
      type: 'schedule',
      timer: 'startup-deadline',
      dueAt: at(91_000),
    })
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
    expect(first.effects).toContainEqual({
      type: 'schedule',
      timer: 'unplugged-window',
      dueAt: at(61_000),
    })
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
      expect(failed.previousState).toBe(waiting)
      expect(failed.state.phase).toBe('idle')
      expect(failed.effects).toContainEqual({
        type: 'cancel',
        timer: 'unplugged-window',
      })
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
      expect(failed.previousState).toBe(starting)
      expect(failed.state.phase).toBe('idle')
      expect(failed.effects).toContainEqual({
        type: 'cancel',
        timer: 'startup-deadline',
      })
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
      ? reduceGun(first.state, { type: 'timerFired', timer: 'unplugged-window', now: at(61_000) })
      : first
    const bill = final.effects.find((effect) => effect.type === 'persistBill')
    expect(final.state.phase).toBe('idle')
    if (policy === 'STRICT_IMMEDIATE_FAILURE') {
      expect(first.previousState).toBe(initial)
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
    const timeout = reduceGun(start.state, {
      type: 'timerFired',
      timer: 'startup-deadline',
      now: at(91_000),
    })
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
    const charging = reduceGun(startCharging(state()), {
      type: 'meterSnapshot',
      now: at(3_500),
      snapshot: CHARGED_SNAPSHOT,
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
})

describe('card and VIN authorization', () => {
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
    expect(transition.effects).toContainEqual({
      type: 'schedule',
      timer: 'auth-deadline',
      dueAt: at(31_000),
    })
  })

  it('locks model/clock and platform transaction at successful 0x32 response time', () => {
    const waiting = reduceGun(
      reduceGun(state(), { type: 'plugIn', now: at(100) }).state,
      { type: 'beginAuthorization', now: at(1_000), method: 'card', request: authRequest('card') },
    ).state
    const transition = reduceGun(waiting, {
      type: 'authorizationResponse',
      now: at(5_000),
      response: authResponse(),
    })
    expect(transition.state.phase).toBe('starting')
    expect(transition.state.startAttempt).toMatchObject({
      createdAt: at(5_000),
      clockOffsetMs: 28_800_000,
      source: 'card',
      transactionId: TRANSACTION,
    })
    expect(transition.effects).toContainEqual({ type: 'cancel', timer: 'auth-deadline' })
    expect(transition.effects).toContainEqual({
      type: 'schedule',
      timer: 'startup-deadline',
      dueAt: at(95_000),
    })
  })

  it.each([
    ['explicit failure', { type: 'authorizationResponse', now: at(2_000), response: authResponse({ result: 0 }) }],
    ['timeout', { type: 'timerFired', now: at(31_000), timer: 'auth-deadline' }],
  ] as const)('%s ends waiting with an event and no bill', (_title, command) => {
    const waiting = reduceGun(
      reduceGun(state(), { type: 'plugIn', now: at(100) }).state,
      {
        type: 'beginAuthorization',
        now: at(1_000),
        method: 'vin',
        request: authRequest('vin'),
      },
    ).state
    const transition = reduceGun(waiting, command)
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
    const authorized = reduceGun(waiting, {
      type: 'authorizationResponse',
      now: at(5_000),
      response: authResponse({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
    }).state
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
      const response = reduceGun(unsafeState, {
        type: 'authorizationResponse',
        now: at(3_000),
        response: authResponse({ transactionId: Buffer.from(OTHER_TRANSACTION) }),
      })
      expect(response.previousState).toBe(unsafeState)
      expect(response.state.phase).toBe('idle')
      expect(response.effects).toContainEqual({ type: 'cancel', timer: 'auth-deadline' })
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

describe('charging and stop settlement', () => {
  it('matches the V1.6 13.1 stop table on PDF physical pages 42-44', () => {
    expect(GUN_STOP_REASON).toEqual({
      'platform-stop': 0x40,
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

  function stopCommand(cause: StopCause, now: number): GunCommand {
    if (cause === 'local-stop') return { type: 'localStop', now }
    if (cause === 'unplugged') return { type: 'unplug', now }
    if (cause === 'emergency-stop') return { type: 'emergencyStop', now }
    if (
      cause === 'module-fault' ||
      cause === 'device-fault' ||
      cause === 'temperature' ||
      cause === 'electronic-lock'
    ) {
      return { type: 'setFault', now, fault: cause }
    }
    return { type: 'stopCharging', now, cause }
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
    let current = startCharging(state({ pileType }), pileType)
    current = reduceGun(current, {
      type: 'meterSnapshot',
      now: at(900_000),
      snapshot: CHARGED_SNAPSHOT,
    }).state
    const transition = reduceGun(current, stopCommand(cause, at(901_000)))
    const sent = messages(transition.effects)
    const record = transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record
    expect(transition.state.phase).toBe('idle')
    expect(transition.effects).toContainEqual({ type: 'cancel', timer: 'charging-tick' })
    expect(sent.map((message) => message.type)).toEqual(
      pileType === 'DC'
        ? abnormal
          ? [0x19, 0x21, 0x13, 0x3b]
          : [0x19, 0x13, 0x3b]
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
    if (pileType === 'DC' && abnormal) {
      const selected = CHARGER_STOP_FAULTS[
        cause as keyof typeof CHARGER_STOP_FAULTS
      ]
      expect(sent.find((message) => message.type === 0x21)?.body).toMatchObject({
        faultStop: 1,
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
    let current = startCharging(state({ pileType: 'DC' }), 'DC')
    current = reduceGun(current, {
      type: 'meterSnapshot',
      now: at(10_000),
      snapshot: {
        ...CHARGED_SNAPSHOT,
        endTime: new Date(CHARGED_SNAPSHOT.startTime.getTime() + 30_000),
        totalEnergy4: 1_500n,
        meterEnd4: 13_500n,
      },
    }).state
    const stopped = reduceGun(current, {
      type: 'stopCharging',
      now: at(11_000),
      cause: 'local-stop',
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
    const stopped = reduceGun(startCharging(state()), {
      type: 'localStop',
      now: at(4_000),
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
    expect(persisted.sharp.energyTenThousandths).toBe(0n)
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
    const transition = reduceGun(charging, { type: 'unplug', now: at(4_000) })
    expect(transition.state).toMatchObject({ atHome: false, pluggedIn: false, phase: 'idle' })
    expect(transition.effects.find((effect) => effect.type === 'persistBill')?.bill.record.stopReason).toBe(0x6b)
  })

  it('module fault command stops the active order and remains until cleared', () => {
    const charging = startCharging(state({ pileType: 'DC' }), 'DC')
    const transition = reduceGun(charging, {
      type: 'setFault',
      now: at(4_000),
      fault: 'module-fault',
    })
    expect(transition.state).toMatchObject({
      phase: 'idle',
      fault: 'module-fault',
      lastStopReason: 0x71,
    })
    expect(messages(transition.effects).map((message) => message.type)).toEqual([
      0x19,
      0x21,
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
    const transition = reduceGun(charging, {
      type: 'remoteStop',
      now: at(4_000),
      request: { pileCode: PILE, gunCode: GUN },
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
})
