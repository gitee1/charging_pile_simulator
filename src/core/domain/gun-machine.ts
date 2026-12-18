import { Buffer } from 'node:buffer'

import type { BillingSnapshot } from '../billing/engine'
import { protocolDate } from '../billing/clock'
import { Fraction } from '../billing/fraction'
import { copyBillingModel, type BillingModel } from '../billing/model'
import {
  bmsChargingEndCodec,
  bmsHandshakeCodec,
  bmsParametersCodec,
  MessageType,
  type BmsChargingEnd,
  type BmsHandshake,
  type BmsParameters,
  type ChargerStop,
  type GunCode,
  type HardwareFaults,
  type PileCode,
  type PileStartRequest,
  type PlatformStartResponse,
  type RealtimeData,
  type RemoteStartRequest,
  type RemoteStartResponse,
  type RemoteStopRequest,
  type RemoteStopResponse,
  type StopReason,
  type TransactionRecord,
} from '../protocol/messages'
import {
  mapStartupFailureToStopReason,
  remoteStartFailure,
  type RemoteStartFailure,
  type StartupFailure,
} from './start-policy'

export type GunTimer =
  | 'auth-deadline'
  | 'unplugged-window'
  | 'startup-deadline'
  | 'settlement-deadline'

export interface TimerRegistration {
  readonly timer: GunTimer
  readonly token: number
  readonly dueAt: number
}

export type GunPhase =
  | 'idle'
  | 'waiting-for-auth'
  | 'waiting-for-plug'
  | 'starting'
  | 'charging'
  | 'settlement-pending'

export type StartSource = 'remote' | 'card' | 'vin'

export type GunFault =
  | 'device-fault'
  | 'module-fault'
  | 'temperature'
  | 'electronic-lock'

// Per-gun FIFO keeps functional-test replays deterministic without unbounded runtime growth.
export const TRANSACTION_LEDGER_LIMIT = 256

export interface TransactionLedgerEntry {
  readonly transactionId: Buffer
  readonly source: StartSource
  readonly remoteRequest?: {
    readonly logicalCard: string
    readonly physicalCard: Buffer
    readonly balance: bigint
  }
  readonly remoteResponse?: {
    readonly result: 0 | 1
    readonly failureReason: 0 | 1 | 2 | 3 | 4 | 5
  }
}

export type StopCause =
  | 'local-stop'
  | 'unplugged'
  | 'emergency-stop'
  | 'module-fault'
  | 'device-fault'
  | 'temperature'
  | 'electronic-lock'
  | 'soc-target'
  | 'energy-target'
  | 'amount-target'
  | 'time-target'
  | 'platform-stop'
  | 'disconnect'
  | 'bms-handshake-timeout'
  | 'bms-identification-timeout'
  | 'bms-parameters-timeout'
  | 'bms-ready-timeout'
  | 'bms-status-timeout'
  | 'bms-demand-timeout'
  | 'bms-information-timeout'

export type SupportedMessage =
  | { type: typeof MessageType.PILE_START_REQUEST; body: PileStartRequest }
  | { type: typeof MessageType.REMOTE_START_RESPONSE; body: RemoteStartResponse }
  | { type: typeof MessageType.REMOTE_STOP_RESPONSE; body: RemoteStopResponse }
  | { type: typeof MessageType.REALTIME_DATA; body: RealtimeData }
  | { type: typeof MessageType.BMS_HANDSHAKE; body: BmsHandshake }
  | { type: typeof MessageType.BMS_PARAMETERS; body: BmsParameters }
  | { type: typeof MessageType.BMS_CHARGING_END; body: BmsChargingEnd }
  | { type: typeof MessageType.CHARGER_STOP; body: ChargerStop }
  | { type: typeof MessageType.TRANSACTION_RECORD; body: TransactionRecord }

export interface BillRecord {
  readonly record: TransactionRecord
  readonly originalTransactionKey?: string
  readonly model: Readonly<BillingModel>
  readonly clockOffsetMs: number
  readonly createdAt: number
}

export interface BusinessEvent {
  readonly kind: string
  readonly at: number
  readonly detail?: string
}

type TransactionHeaderKeys = 'transactionId' | 'pileCode' | 'gunCode'

export interface DcProtocolProfile {
  readonly handshake: Omit<BmsHandshake, TransactionHeaderKeys>
  readonly parameters: Omit<BmsParameters, TransactionHeaderKeys>
  readonly chargingEnd: Omit<
    BmsChargingEnd,
    | TransactionHeaderKeys
    | 'stopSocPercent'
    | 'chargedMinutes'
    | 'outputEnergyTenths'
  >
}

export type GunEffect =
  | { type: 'send'; message: SupportedMessage }
  | ({ type: 'schedule' } & TimerRegistration)
  | ({ type: 'cancel' } & TimerRegistration)
  | { type: 'persistBill'; bill: BillRecord }
  | { type: 'event'; event: BusinessEvent }

export interface AuthAttempt {
  readonly method: 'card' | 'vin'
  readonly createdAt: number
  readonly generation: number
  readonly request: PileStartRequest
}

export interface StartAttempt {
  readonly source: StartSource
  readonly createdAt: number
  readonly transactionId: Buffer
  readonly logicalCard: string
  readonly physicalCard: Buffer
  readonly vin: string
  readonly balance: bigint
  readonly model: Readonly<BillingModel>
  readonly clockOffsetMs: number
  readonly ratedPowerWatts: bigint
  readonly snapshot: BillingSnapshot
}

export interface PendingStop {
  readonly cause: StopCause
  readonly requestedAt: number
  readonly settlementAt: number
}

export interface RecentRemoteStop {
  readonly transactionId: Buffer
  readonly result: 1
  readonly failureReason: 0
}

export interface GunState {
  readonly pileCode: PileCode
  readonly gunCode: GunCode
  readonly pileType: 'AC' | 'DC'
  readonly connected: boolean
  readonly workAllowed: boolean
  readonly unpluggedStartPolicy:
    | 'V16_WAIT_60_SECONDS'
    | 'STRICT_IMMEDIATE_FAILURE'
  readonly authTimeoutMs: number
  readonly billingModel?: Readonly<BillingModel>
  readonly clockOffsetMs: number
  readonly ratedPowerWatts: bigint
  readonly meterStart4: bigint
  readonly initialSocPercent: number
  readonly dcProfile?: DcProtocolProfile
  readonly phase: GunPhase
  readonly atHome: boolean
  readonly pluggedIn: boolean
  readonly emergencyStopped: boolean
  readonly fault?: GunFault
  readonly authAttempt?: AuthAttempt
  readonly startAttempt?: StartAttempt
  readonly pendingStop?: PendingStop
  readonly transactionLedger: readonly TransactionLedgerEntry[]
  readonly recentRemoteStop?: RecentRemoteStop
  readonly lastStopReason?: StopReason
  readonly timers: Readonly<Partial<Record<GunTimer, TimerRegistration>>>
  readonly nextTimerToken: number
  readonly nextAuthGeneration: number
}

export interface InitialGunOptions {
  pileCode: PileCode
  gunCode: GunCode
  pileType: 'AC' | 'DC'
  connected: boolean
  workAllowed: boolean
  unpluggedStartPolicy:
    | 'V16_WAIT_60_SECONDS'
    | 'STRICT_IMMEDIATE_FAILURE'
  authTimeoutMs: number
  billingModel?: BillingModel
  clockOffsetMs: number
  ratedPowerWatts?: bigint
  meterStart4: bigint
  initialSocPercent: number
  dcProfile?: DcProtocolProfile
}

export type GunCommand =
  | { type: 'takeGun'; now: number }
  | { type: 'returnGun'; now: number }
  | { type: 'setWorkAllowed'; now: number; allowed: boolean }
  | { type: 'plugIn'; now: number }
  | { type: 'unplug'; now: number; snapshot?: BillingSnapshot }
  | {
      type: 'setFault'
      now: number
      fault: GunFault
      snapshot?: BillingSnapshot
    }
  | { type: 'clearFault'; now: number }
  | { type: 'emergencyStop'; now: number; snapshot?: BillingSnapshot }
  | { type: 'resetEmergencyStop'; now: number }
  | { type: 'localStop'; now: number; snapshot?: BillingSnapshot }
  | { type: 'remoteStart'; now: number; request: RemoteStartRequest }
  | {
      type: 'remoteStop'
      now: number
      request: RemoteStopRequest
      snapshot?: BillingSnapshot
    }
  | {
      type: 'beginAuthorization'
      now: number
      method: 'card' | 'vin'
      request: PileStartRequest
    }
  | {
      type: 'authorizationResponse'
      now: number
      generation: number
      response: PlatformStartResponse
    }
  | { type: 'cancelAuthorization'; now: number; reason: string }
  | ({ type: 'timerFired'; now: number } & TimerRegistration)
  | { type: 'startupFailed'; now: number; failure: StartupFailure }
  | { type: 'enterCharging'; now: number; expectedTransactionId?: Buffer }
  | { type: 'meterSnapshot'; now: number; snapshot: BillingSnapshot }
  | {
      type: 'stopCharging'
      now: number
      cause: StopCause
      snapshot?: BillingSnapshot
    }
  | { type: 'finalizeSettlement'; now: number; snapshot: BillingSnapshot }

export interface Transition {
  readonly previousState: GunState
  readonly state: GunState
  readonly effects: readonly GunEffect[]
  readonly accepted: boolean
  readonly reason?: string
}

type GunEffectDraft =
  | Exclude<GunEffect, { type: 'schedule' | 'cancel' }>
  | { type: 'schedule'; timer: GunTimer; dueAt: number }
  | { type: 'cancel'; timer: GunTimer }

type NonTimerEffect = Exclude<GunEffect, { type: 'schedule' | 'cancel' }>

const EMPTY_TRANSACTION = Buffer.alloc(16)
const HARDWARE_OK: HardwareFaults = {
  emergencyStop: false,
  noRectifierModule: false,
  outletOvertemperature: false,
  acSurgeProtection: false,
  dc20Communication: false,
  fc08Communication: false,
  meterCommunication: false,
  cardReaderCommunication: false,
  rc10Communication: false,
  fanControlBoard: false,
  dcFuse: false,
  highVoltageContactor: false,
  doorOpen: false,
}

// 云快充平台协议 V1.6 13.1，PDF 物理页 42-44。
export const GUN_STOP_REASON = {
  'local-stop': 0x45,
  unplugged: 0x6b,
  'emergency-stop': 0x72,
  'module-fault': 0x71,
  'device-fault': 0x6a,
  temperature: 0x74,
  'electronic-lock': 0x77,
  'soc-target': 0x41,
  'energy-target': 0x42,
  'amount-target': 0x43,
  'time-target': 0x44,
  'platform-stop': 0x40,
  disconnect: 0x83,
} as const satisfies Readonly<
  Record<Exclude<StopCause, ScenarioAbortStopCause>, StopReason>
>

type ScenarioAbortStopCause = Extract<StopCause, `bms-${string}-timeout`>

const SCENARIO_ABORT_STOP_REASON = {
  'bms-handshake-timeout': 0x59,
  'bms-identification-timeout': 0x5a,
  'bms-parameters-timeout': 0x5b,
  'bms-ready-timeout': 0x5c,
  'bms-status-timeout': 0x5d,
  'bms-demand-timeout': 0x5e,
  'bms-information-timeout': 0x5f,
} as const satisfies Readonly<Record<ScenarioAbortStopCause, StopReason>>

function stopReasonForCause(cause: StopCause): StopReason {
  if (cause in SCENARIO_ABORT_STOP_REASON) {
    return SCENARIO_ABORT_STOP_REASON[cause as ScenarioAbortStopCause]
  }
  return GUN_STOP_REASON[
    cause as Exclude<StopCause, ScenarioAbortStopCause>
  ]
}

const ABNORMAL_STOPS = new Set<StopCause>([
  'unplugged',
  'emergency-stop',
  'module-fault',
  'device-fault',
  'temperature',
  'electronic-lock',
  'disconnect',
  'bms-handshake-timeout',
  'bms-identification-timeout',
  'bms-parameters-timeout',
  'bms-ready-timeout',
  'bms-status-timeout',
  'bms-demand-timeout',
  'bms-information-timeout',
])

function copyBuffer(value: Buffer): Buffer {
  return Buffer.from(value)
}

function ownDcProfile(profile: DcProtocolProfile): DcProtocolProfile {
  return {
    handshake: {
      ...profile.handshake,
      bmsProtocolVersion: copyBuffer(profile.handshake.bmsProtocolVersion),
      batteryPackSerial: copyBuffer(profile.handshake.batteryPackSerial),
      softwareVersion: copyBuffer(profile.handshake.softwareVersion),
    },
    parameters: { ...profile.parameters },
    chargingEnd: { ...profile.chargingEnd },
  }
}

function snapshotModel(model: BillingModel): Readonly<BillingModel> {
  return copyBillingModel(model)
}

function zeroSnapshot(state: GunState, createdAt: number): BillingSnapshot {
  const model = state.billingModel
  if (!model) throw new Error('A billing model is required for a start attempt')
  const startTime = protocolDate(createdAt, state.clockOffsetMs, 'startTime')
  const currentMeter4 =
    state.startAttempt?.snapshot.meterEnd4 ?? state.meterStart4
  return {
    startTime,
    endTime: new Date(startTime),
    meterStart4: currentMeter4,
    meterEnd4: currentMeter4,
    totalEnergy4: 0n,
    totalLossEnergy4: 0n,
    totalAmount4: 0n,
    socPercent: state.initialSocPercent,
    buckets: {
      sharp: {
        price5: model.sharpElectricityRate + model.sharpServiceRate,
        energy4: 0n,
        lossEnergy4: 0n,
        amount4: 0n,
      },
      peak: {
        price5: model.peakElectricityRate + model.peakServiceRate,
        energy4: 0n,
        lossEnergy4: 0n,
        amount4: 0n,
      },
      flat: {
        price5: model.flatElectricityRate + model.flatServiceRate,
        energy4: 0n,
        lossEnergy4: 0n,
        amount4: 0n,
      },
      valley: {
        price5: model.valleyElectricityRate + model.valleyServiceRate,
        energy4: 0n,
        lossEnergy4: 0n,
        amount4: 0n,
      },
    },
  }
}

function ownSnapshot(snapshot: BillingSnapshot): BillingSnapshot {
  return {
    ...snapshot,
    startTime: new Date(snapshot.startTime),
    endTime: new Date(snapshot.endTime),
    buckets: {
      sharp: { ...snapshot.buckets.sharp },
      peak: { ...snapshot.buckets.peak },
      flat: { ...snapshot.buckets.flat },
      valley: { ...snapshot.buckets.valley },
    },
  }
}

const BILLING_BUCKETS = ['sharp', 'peak', 'flat', 'valley'] as const
const BILLING_RATE_FIELDS = {
  sharp: ['sharpElectricityRate', 'sharpServiceRate'],
  peak: ['peakElectricityRate', 'peakServiceRate'],
  flat: ['flatElectricityRate', 'flatServiceRate'],
  valley: ['valleyElectricityRate', 'valleyServiceRate'],
} as const satisfies Readonly<
  Record<
    (typeof BILLING_BUCKETS)[number],
    readonly [keyof BillingModel, keyof BillingModel]
  >
>
const UINT32_MAX = 0xffff_ffffn
const UINT40_MAX = 0xff_ffff_ffffn
const WATT_MS_PER_ENERGY4 = 360_000n
const HALF_ENERGY4_WATT_MS = WATT_MS_PER_ENERGY4 / 2n
const LOSS4_DENOMINATOR = 36_000_000n
const AMOUNT4_DENOMINATOR = 3_600_000_000_000n

function firstWattMillisecondsAtLeast(
  start: bigint,
  end: bigint,
  target: bigint,
  serialize: (wattMilliseconds: bigint) => bigint,
): bigint {
  let low = start
  let high = end
  while (low < high) {
    const middle = low + (high - low) / 2n
    if (serialize(middle) >= target) high = middle
    else low = middle + 1n
  }
  return low
}

function validBucketEconomics(
  model: Readonly<BillingModel>,
  name: (typeof BILLING_BUCKETS)[number],
  bucket: BillingSnapshot['buckets'][(typeof BILLING_BUCKETS)[number]],
): boolean {
  const [electricityField, serviceField] = BILLING_RATE_FIELDS[name]
  const price5 = BigInt(model[electricityField] as bigint) +
    BigInt(model[serviceField] as bigint)
  if (bucket.price5 !== price5) return false

  const energyStart =
    bucket.energy4 === 0n
      ? 0n
      : bucket.energy4 * WATT_MS_PER_ENERGY4 - HALF_ENERGY4_WATT_MS
  const energyEnd =
    bucket.energy4 * WATT_MS_PER_ENERGY4 + HALF_ENERGY4_WATT_MS
  const lossMultiplier = BigInt(100 + model.lossPercent)
  const serializeLoss = (wattMilliseconds: bigint) =>
    new Fraction(
      wattMilliseconds * lossMultiplier,
      LOSS4_DENOMINATOR,
    ).roundHalfUp(1n)
  const serializeAmount = (wattMilliseconds: bigint) =>
    new Fraction(
      wattMilliseconds * lossMultiplier * price5,
      AMOUNT4_DENOMINATOR,
    ).roundHalfUp(1n)

  const lossStart = firstWattMillisecondsAtLeast(
    energyStart,
    energyEnd,
    bucket.lossEnergy4,
    serializeLoss,
  )
  const lossEnd = firstWattMillisecondsAtLeast(
    energyStart,
    energyEnd,
    bucket.lossEnergy4 + 1n,
    serializeLoss,
  )
  const amountStart = firstWattMillisecondsAtLeast(
    energyStart,
    energyEnd,
    bucket.amount4,
    serializeAmount,
  )
  const amountEnd = firstWattMillisecondsAtLeast(
    energyStart,
    energyEnd,
    bucket.amount4 + 1n,
    serializeAmount,
  )
  const jointStart = lossStart > amountStart ? lossStart : amountStart
  const jointEnd = lossEnd < amountEnd ? lossEnd : amountEnd
  return jointStart < jointEnd
}

function validBillingSnapshot(
  state: GunState,
  now: number,
  snapshot: BillingSnapshot,
): boolean {
  const attempt = state.startAttempt
  if (!attempt) return false
  const previous = attempt.snapshot
  if (
    !(snapshot.startTime instanceof Date) ||
    !(snapshot.endTime instanceof Date) ||
    snapshot.startTime.getTime() !== previous.startTime.getTime() ||
    snapshot.endTime.getTime() !==
      protocolDate(now, attempt.clockOffsetMs, 'snapshot.endTime').getTime() ||
    snapshot.endTime.getTime() < previous.endTime.getTime() ||
    snapshot.meterStart4 !== previous.meterStart4 ||
    !Number.isInteger(snapshot.socPercent) ||
    snapshot.socPercent < previous.socPercent ||
    snapshot.socPercent > 100
  ) {
    return false
  }
  const totals = [
    snapshot.meterStart4,
    snapshot.meterEnd4,
    snapshot.totalEnergy4,
    snapshot.totalLossEnergy4,
    snapshot.totalAmount4,
  ]
  if (totals.some((value) => typeof value !== 'bigint' || value < 0n))
    return false
  if (
    snapshot.meterStart4 > UINT40_MAX ||
    snapshot.meterEnd4 > UINT40_MAX ||
    snapshot.totalEnergy4 > UINT32_MAX ||
    snapshot.totalLossEnergy4 > UINT32_MAX ||
    snapshot.totalAmount4 > UINT32_MAX ||
    snapshot.totalEnergy4 < previous.totalEnergy4 ||
    snapshot.totalLossEnergy4 < previous.totalLossEnergy4 ||
    snapshot.totalAmount4 < previous.totalAmount4 ||
    snapshot.meterEnd4 !== snapshot.meterStart4 + snapshot.totalEnergy4
  ) {
    return false
  }
  let totalEnergy4 = 0n
  let totalLossEnergy4 = 0n
  let totalAmount4 = 0n
  for (const name of BILLING_BUCKETS) {
    const bucket = snapshot.buckets[name]
    const oldBucket = previous.buckets[name]
    if (
      bucket.price5 !== oldBucket.price5 ||
      bucket.energy4 < oldBucket.energy4 ||
      bucket.lossEnergy4 < oldBucket.lossEnergy4 ||
      bucket.amount4 < oldBucket.amount4 ||
      bucket.energy4 < 0n ||
      bucket.lossEnergy4 < 0n ||
      bucket.amount4 < 0n ||
      bucket.energy4 > UINT32_MAX ||
      bucket.lossEnergy4 > UINT32_MAX ||
      bucket.amount4 > UINT32_MAX
    ) {
      return false
    }
    if (!validBucketEconomics(attempt.model, name, bucket)) return false
    totalEnergy4 += bucket.energy4
    totalLossEnergy4 += bucket.lossEnergy4
    totalAmount4 += bucket.amount4
  }
  return (
    totalEnergy4 === snapshot.totalEnergy4 &&
    totalLossEnergy4 === snapshot.totalLossEnergy4 &&
    totalAmount4 === snapshot.totalAmount4
  )
}

function stateWithSnapshot(
  state: GunState,
  now: number,
  snapshot: BillingSnapshot | undefined,
): GunState | undefined {
  if (!snapshot || !validBillingSnapshot(state, now, snapshot)) return undefined
  return {
    ...state,
    startAttempt: state.startAttempt
      ? { ...state.startAttempt, snapshot: ownSnapshot(snapshot) }
      : undefined,
  }
}

function roundNonnegativeRatio(
  numerator: bigint,
  denominator: bigint,
): bigint {
  if (numerator < 0n || denominator <= 0n)
    throw new Error('Only nonnegative protocol quantities can be rounded')
  return (numerator + denominator / 2n) / denominator
}

function chargedMinutes(snapshot: BillingSnapshot | undefined): number {
  if (!snapshot) return 0
  const elapsedMs = snapshot.endTime.getTime() - snapshot.startTime.getTime()
  return Number(
    [roundNonnegativeRatio(BigInt(elapsedMs), 60_000n), 600n].reduce(
      (minimum, value) => (value < minimum ? value : minimum),
    ),
  )
}

function startAttempt(
  state: GunState,
  input: {
    source: StartSource
    now: number
    transactionId: Buffer
    logicalCard: string
    physicalCard: Buffer
    vin: string
    balance: bigint
  },
): StartAttempt {
  const model = state.billingModel
  if (!model) throw new Error('A billing model is required for a start attempt')
  return {
    source: input.source,
    createdAt: input.now,
    transactionId: copyBuffer(input.transactionId),
    logicalCard: input.logicalCard,
    physicalCard: copyBuffer(input.physicalCard),
    vin: input.vin,
    balance: input.balance,
    model: snapshotModel(model),
    clockOffsetMs: state.clockOffsetMs,
    ratedPowerWatts: state.ratedPowerWatts,
    snapshot: zeroSnapshot(state, input.now),
  }
}

function send(message: SupportedMessage): GunEffect {
  return { type: 'send', message }
}

function ownPileStartRequest(request: PileStartRequest): PileStartRequest {
  return {
    ...request,
    physicalCard: copyBuffer(request.physicalCard),
    passwordMd5: copyBuffer(request.passwordMd5),
  }
}

function ownTransactionLedgerEntry(
  entry: TransactionLedgerEntry,
): TransactionLedgerEntry {
  return {
    transactionId: copyBuffer(entry.transactionId),
    source: entry.source,
    remoteRequest: entry.remoteRequest
      ? {
          ...entry.remoteRequest,
          physicalCard: copyBuffer(entry.remoteRequest.physicalCard),
        }
      : undefined,
    remoteResponse: entry.remoteResponse ? { ...entry.remoteResponse } : undefined,
  }
}

function transactionEntry(
  state: GunState,
  transactionId: Buffer,
): TransactionLedgerEntry | undefined {
  return state.transactionLedger.find((entry) =>
    entry.transactionId.equals(transactionId),
  )
}

function recordTransaction(
  state: GunState,
  entry: TransactionLedgerEntry,
): GunState {
  const owned = ownTransactionLedgerEntry(entry)
  const existingIndex = state.transactionLedger.findIndex((candidate) =>
    candidate.transactionId.equals(entry.transactionId),
  )
  const transactionLedger = state.transactionLedger.map(ownTransactionLedgerEntry)
  if (existingIndex >= 0) {
    transactionLedger[existingIndex] = owned
  } else {
    transactionLedger.push(owned)
    if (transactionLedger.length > TRANSACTION_LEDGER_LIMIT) {
      const activeTransactionId = state.startAttempt?.transactionId
      const removableIndex = transactionLedger.findIndex(
        (candidate) =>
          !activeTransactionId ||
          !candidate.transactionId.equals(activeTransactionId),
      )
      if (removableIndex >= 0) transactionLedger.splice(removableIndex, 1)
    }
  }
  return { ...state, transactionLedger }
}

function recordRemoteTransaction(
  state: GunState,
  request: RemoteStartRequest,
  result: 0 | 1,
  failureReason: 0 | 1 | 2 | 3 | 4 | 5,
): GunState {
  return recordTransaction(state, {
    transactionId: request.transactionId,
    source: 'remote',
    remoteRequest: {
      logicalCard: request.logicalCard,
      physicalCard: request.physicalCard,
      balance: request.balance,
    },
    remoteResponse: { result, failureReason },
  })
}

function matchingRemoteTransaction(
  entry: TransactionLedgerEntry,
  request: RemoteStartRequest,
): boolean {
  return (
    entry.source === 'remote' &&
    entry.remoteRequest?.logicalCard === request.logicalCard &&
    entry.remoteRequest.physicalCard.equals(request.physicalCard) &&
    entry.remoteRequest.balance === request.balance &&
    entry.remoteResponse !== undefined
  )
}

function updateRemoteResponse(
  state: GunState,
  transactionId: Buffer,
  result: 0 | 1,
  failureReason: 0 | 1 | 2 | 3 | 4 | 5,
): GunState {
  const entry = transactionEntry(state, transactionId)
  if (!entry || entry.source !== 'remote' || !entry.remoteRequest) return state
  return recordTransaction(state, {
    ...entry,
    remoteResponse: { result, failureReason },
  })
}

function ownGunState(state: GunState): GunState {
  return {
    ...state,
    pendingStop: state.pendingStop ? { ...state.pendingStop } : undefined,
    recentRemoteStop: state.recentRemoteStop
      ? {
          ...state.recentRemoteStop,
          transactionId: copyBuffer(state.recentRemoteStop.transactionId),
        }
      : undefined,
    transactionLedger: state.transactionLedger.map(ownTransactionLedgerEntry),
    timers: Object.fromEntries(
      Object.entries(state.timers).map(([timer, registration]) => [
        timer,
        registration ? { ...registration } : registration,
      ]),
    ),
    dcProfile: state.dcProfile ? ownDcProfile(state.dcProfile) : undefined,
    authAttempt: state.authAttempt
      ? {
          ...state.authAttempt,
          request: ownPileStartRequest(state.authAttempt.request),
        }
      : undefined,
    startAttempt: state.startAttempt
      ? {
          ...state.startAttempt,
          transactionId: copyBuffer(state.startAttempt.transactionId),
          physicalCard: copyBuffer(state.startAttempt.physicalCard),
          snapshot: ownSnapshot(state.startAttempt.snapshot),
        }
      : undefined,
  }
}

function accepted(
  previousState: GunState,
  state: GunState,
  effects: readonly GunEffectDraft[] = [],
): Transition {
  let nextTimerToken = state.nextTimerToken
  const timers = { ...state.timers }
  const finalized: GunEffect[] = []
  for (const effect of effects) {
    if (effect.type === 'schedule') {
      const registration: TimerRegistration = {
        timer: effect.timer,
        token: nextTimerToken,
        dueAt: effect.dueAt,
      }
      nextTimerToken += 1
      timers[effect.timer] = registration
      finalized.push({ type: 'schedule', ...registration })
      continue
    }
    if (effect.type === 'cancel') {
      const registration = timers[effect.timer]
      if (registration) {
        delete timers[effect.timer]
        finalized.push({ type: 'cancel', ...registration })
      }
      continue
    }
    finalized.push(ownNonTimerEffect(effect))
  }
  return {
    previousState: ownGunState(previousState),
    state: ownGunState({ ...state, timers, nextTimerToken }),
    effects: finalized,
    accepted: true,
  }
}

function rejected(previousState: GunState, reason: string): Transition {
  return {
    previousState: ownGunState(previousState),
    state: ownGunState(previousState),
    effects: [],
    accepted: false,
    reason,
  }
}

function remoteResponse(
  request: RemoteStartRequest,
  result: 0 | 1,
  failureReason: 0 | 1 | 2 | 3 | 4 | 5,
): SupportedMessage {
  return {
    type: MessageType.REMOTE_START_RESPONSE,
    body: {
      pileCode: request.pileCode,
      gunCode: request.gunCode,
      transactionId: copyBuffer(request.transactionId),
      result,
      failureReason,
    },
  }
}

function responseForAttempt(
  state: GunState,
  result: 0 | 1,
  failureReason: 0 | 1 | 2 | 3 | 4 | 5,
): SupportedMessage {
  const attempt = state.startAttempt
  if (!attempt) throw new Error('A start attempt is required')
  return {
    type: MessageType.REMOTE_START_RESPONSE,
    body: {
      pileCode: state.pileCode,
      gunCode: state.gunCode,
      transactionId: copyBuffer(attempt.transactionId),
      result,
      failureReason,
    },
  }
}

function realtime(state: GunState, status: 1 | 2 | 3): RealtimeData {
  const attempt = state.startAttempt
  const snapshot = attempt?.snapshot
  return {
    transactionId: copyBuffer(attempt?.transactionId ?? EMPTY_TRANSACTION),
    pileCode: state.pileCode,
    gunCode: state.gunCode,
    status,
    gunAtHome: state.atHome ? 1 : 0,
    pluggedIn: state.pluggedIn ? 1 : 0,
    outputVoltageTenths: 0,
    outputCurrentTenths: 0,
    gunTemperatureCelsius: -50,
    gunCableCode: 0n,
    socPercent: state.pileType === 'AC' ? 0 : (snapshot?.socPercent ?? 0),
    batteryMaxTemperatureCelsius: -50,
    chargedMinutes: chargedMinutes(snapshot),
    remainingMinutes: 0,
    energyTenThousandths: snapshot?.totalEnergy4 ?? 0n,
    lossEnergyTenThousandths: snapshot?.totalLossEnergy4 ?? 0n,
    amountTenThousandths: snapshot?.totalAmount4 ?? 0n,
    hardwareFaults: {
      ...HARDWARE_OK,
      emergencyStop: state.emergencyStopped,
      noRectifierModule:
        state.fault === 'device-fault' || state.fault === 'module-fault',
      outletOvertemperature: state.fault === 'temperature',
      highVoltageContactor: state.fault === 'electronic-lock',
    },
  }
}

// Derive the same bill as a disconnect stop without changing the running gun.
export function createPowerLossBill(state: GunState, snapshot?: BillingSnapshot): BillRecord | undefined {
  const attempt = state.startAttempt
  if (!attempt || state.phase !== 'charging') return undefined
  const effective = snapshot
    ? stateWithSnapshot(state, snapshot.endTime.getTime() - attempt.clockOffsetMs, snapshot) ?? state
    : state
  const capturedAt = (effective.startAttempt ?? attempt).snapshot.endTime.getTime() - attempt.clockOffsetMs
  return {
    record: transactionRecord(effective, capturedAt, stopReasonForCause('disconnect')),
    model: attempt.model,
    clockOffsetMs: attempt.clockOffsetMs,
    createdAt: capturedAt,
  }
}

function transactionRecord(
  state: GunState,
  now: number,
  stopReason: StopReason,
  selectedAttempt = state.startAttempt,
): TransactionRecord {
  const attempt = selectedAttempt
  if (!attempt) throw new Error('A start attempt is required')
  const snapshot = attempt.snapshot
  const endTime = protocolDate(
    Math.max(now, attempt.createdAt),
    attempt.clockOffsetMs,
    'endTime',
  )
  const bucket = (name: keyof BillingSnapshot['buckets']) => ({
    priceHundredThousandths: snapshot.buckets[name].price5,
    energyTenThousandths: snapshot.buckets[name].energy4,
    lossEnergyTenThousandths: snapshot.buckets[name].lossEnergy4,
    amountTenThousandths: snapshot.buckets[name].amount4,
  })
  return {
    transactionId: copyBuffer(attempt.transactionId),
    pileCode: state.pileCode,
    gunCode: state.gunCode,
    startTime: new Date(snapshot.startTime),
    endTime,
    sharp: bucket('sharp'),
    peak: bucket('peak'),
    flat: bucket('flat'),
    valley: bucket('valley'),
    meterStartTenThousandths: snapshot.meterStart4,
    meterEndTenThousandths: snapshot.meterEnd4,
    totalEnergyTenThousandths: snapshot.totalEnergy4,
    totalLossEnergyTenThousandths: snapshot.totalLossEnergy4,
    totalAmountTenThousandths: snapshot.totalAmount4,
    vin: attempt.vin,
    transactionType:
      attempt.source === 'remote' ? 1 : attempt.source === 'card' ? 2 : 5,
    transactionTime: endTime,
    stopReason,
    physicalCard: copyBuffer(attempt.physicalCard),
  }
}

function ownTransactionRecord(record: TransactionRecord): TransactionRecord {
  return {
    ...record,
    transactionId: copyBuffer(record.transactionId),
    startTime: new Date(record.startTime),
    endTime: new Date(record.endTime),
    sharp: { ...record.sharp },
    peak: { ...record.peak },
    flat: { ...record.flat },
    valley: { ...record.valley },
    transactionTime: new Date(record.transactionTime),
    physicalCard: copyBuffer(record.physicalCard),
  }
}

function ownSupportedMessage(message: SupportedMessage): SupportedMessage {
  switch (message.type) {
    case MessageType.PILE_START_REQUEST:
      return { type: message.type, body: ownPileStartRequest(message.body) }
    case MessageType.REMOTE_START_RESPONSE:
      return {
        type: message.type,
        body: {
          ...message.body,
          transactionId: copyBuffer(message.body.transactionId),
        },
      }
    case MessageType.REMOTE_STOP_RESPONSE:
      return { type: message.type, body: { ...message.body } }
    case MessageType.REALTIME_DATA:
      return {
        type: message.type,
        body: {
          ...message.body,
          transactionId: copyBuffer(message.body.transactionId),
          hardwareFaults: { ...message.body.hardwareFaults },
        },
      }
    case MessageType.BMS_HANDSHAKE:
      return {
        type: message.type,
        body: {
          ...message.body,
          transactionId: copyBuffer(message.body.transactionId),
          bmsProtocolVersion: copyBuffer(message.body.bmsProtocolVersion),
          batteryPackSerial: copyBuffer(message.body.batteryPackSerial),
          softwareVersion: copyBuffer(message.body.softwareVersion),
        },
      }
    case MessageType.BMS_PARAMETERS:
    case MessageType.BMS_CHARGING_END:
    case MessageType.CHARGER_STOP:
      return {
        type: message.type,
        body: {
          ...message.body,
          transactionId: copyBuffer(message.body.transactionId),
        },
      } as SupportedMessage
    case MessageType.TRANSACTION_RECORD:
      return {
        type: message.type,
        body: ownTransactionRecord(message.body),
      }
  }
}

function ownNonTimerEffect(effect: NonTimerEffect): NonTimerEffect {
  if (effect.type === 'send') {
    return { type: 'send', message: ownSupportedMessage(effect.message) }
  }
  if (effect.type === 'persistBill') {
    return {
      type: 'persistBill',
      bill: { ...effect.bill, record: ownTransactionRecord(effect.bill.record) },
    }
  }
  return { type: 'event', event: { ...effect.event } }
}

function settleAttempt(
  state: GunState,
  now: number,
  stopReason: StopReason,
  prefix: readonly GunEffectDraft[] = [],
): Transition {
  const attempt = state.startAttempt
  if (!attempt) return rejected(state, '当前无启动尝试')
  const record = transactionRecord(state, now, stopReason)
  const persistedRecord = ownTransactionRecord(record)
  const bill: BillRecord = {
    record: persistedRecord,
    model: attempt.model,
    clockOffsetMs: attempt.clockOffsetMs,
    createdAt: now,
  }
  const next: GunState = {
    ...state,
    phase: 'idle',
    meterStart4: record.meterEndTenThousandths,
    startAttempt: undefined,
    authAttempt: undefined,
    pendingStop: undefined,
    lastStopReason: stopReason,
  }
  return accepted(state, next, [
    ...prefix,
    { type: 'persistBill', bill },
    send({
      type: MessageType.TRANSACTION_RECORD,
      body: ownTransactionRecord(record),
    }),
  ])
}

function failedAttemptEffects(
  state: GunState,
  attempt: StartAttempt,
  now: number,
  stopReason: StopReason,
): GunEffect[] {
  const record = transactionRecord(state, now, stopReason, attempt)
  const persistedRecord = ownTransactionRecord(record)
  const bill: BillRecord = {
    record: persistedRecord,
    model: attempt.model,
    clockOffsetMs: attempt.clockOffsetMs,
    createdAt: now,
  }
  return [
    { type: 'persistBill', bill },
    send({
      type: MessageType.TRANSACTION_RECORD,
      body: ownTransactionRecord(record),
    }),
  ]
}

function dcHeader(state: GunState) {
  const attempt = state.startAttempt
  if (!attempt) throw new Error('A start attempt is required')
  return {
    transactionId: copyBuffer(attempt.transactionId),
    pileCode: state.pileCode,
    gunCode: state.gunCode,
  }
}

function dcStartMessages(state: GunState): GunEffect[] {
  const header = dcHeader(state)
  const profile = state.dcProfile
  if (!profile) throw new Error('A DC protocol profile is required')
  const vin = state.startAttempt?.vin || profile.handshake.vin
  return [
    send({
      type: MessageType.BMS_HANDSHAKE,
      body: {
        ...header,
        ...profile.handshake,
        bmsProtocolVersion: copyBuffer(profile.handshake.bmsProtocolVersion),
        batteryPackSerial: copyBuffer(profile.handshake.batteryPackSerial),
        vin,
        softwareVersion: copyBuffer(profile.handshake.softwareVersion),
      },
    }),
    send({
      type: MessageType.BMS_PARAMETERS,
      body: {
        ...header,
        ...profile.parameters,
      },
    }),
  ]
}

function dcChargingEndMessage(state: GunState): GunEffect {
  const header = dcHeader(state)
  const profile = state.dcProfile
  if (!profile) throw new Error('A DC protocol profile is required')
  const snapshot = state.startAttempt?.snapshot
  return send({
    type: MessageType.BMS_CHARGING_END,
    body: {
      ...header,
      ...profile.chargingEnd,
      stopSocPercent: snapshot?.socPercent ?? 0,
      chargedMinutes: chargedMinutes(snapshot),
      outputEnergyTenths: Number(
        [
          roundNonnegativeRatio(snapshot?.totalEnergy4 ?? 0n, 1000n),
          10_000n,
        ].reduce((minimum, value) => (value < minimum ? value : minimum)),
      ),
    },
  })
}

function dcChargerStopMessage(state: GunState, cause: StopCause): GunEffect {
  const targetReached =
    cause === 'soc-target' ||
    cause === 'energy-target' ||
    cause === 'amount-target' ||
    cause === 'time-target'
  const manualStop = cause === 'local-stop' || cause === 'platform-stop'
  const abnormalStop = ABNORMAL_STOPS.has(cause)
  return send({
    type: MessageType.CHARGER_STOP,
    body: {
      ...dcHeader(state),
      conditionReached: targetReached ? 1 : 0,
      manualStop: manualStop ? 1 : 0,
      faultStop: abnormalStop ? 1 : 0,
      bmsInitiatedStop: 0,
      chargerOvertemperatureFault: cause === 'temperature' ? 1 : 0,
      chargingConnectorFault:
        cause === 'unplugged' || cause === 'electronic-lock' ? 1 : 0,
      chargerInternalOvertemperatureFault: 0,
      energyTransferFault: cause === 'module-fault' ? 1 : 0,
      emergencyStopFault: cause === 'emergency-stop' ? 1 : 0,
      otherFault: cause === 'device-fault' ? 1 : 0,
      currentMismatchError: 0,
      abnormalVoltageError: 0,
    },
  })
}

function dcStopMessages(state: GunState, cause: StopCause): GunEffect[] {
  return [dcChargerStopMessage(state, cause), dcChargingEndMessage(state)]
}

function startupFailureForState(state: GunState): RemoteStartFailure | undefined {
  if (!state.billingModel) return 'no-billing-model'
  if (!state.connected) return 'offline'
  if (!state.workAllowed || state.fault || state.emergencyStopped)
    return 'device-fault'
  if (state.phase !== 'idle') return 'already-charging'
  if (!state.pluggedIn) return 'unplugged'
  return undefined
}

function physicalStartupFailure(state: GunState): StartupFailure | undefined {
  if (!state.connected) return 'offline'
  if (!state.workAllowed) return 'device-fault'
  if (state.emergencyStopped) return 'emergency-stop'
  if (state.fault) return state.fault
  if (!state.pluggedIn) return 'unplugged'
  return undefined
}

function terminateUnsafeAttempt(
  state: GunState,
  previousState: GunState,
  now: number,
  failure: StartupFailure,
  timer: GunTimer,
  prefix: readonly GunEffectDraft[] = [],
): Transition {
  const settled = settleAttempt(
    state,
    now,
    mapStartupFailureToStopReason(failure),
    [{ type: 'cancel', timer }, ...prefix],
  )
  return { ...settled, previousState: ownGunState(previousState) }
}

export function createInitialGunState(options: InitialGunOptions): GunState {
  if (options.pileType === 'DC' && !options.dcProfile) {
    throw new Error('A DC protocol profile is required for a DC gun')
  }
  if (options.dcProfile) {
    const header = {
      transactionId: Buffer.alloc(16),
      pileCode: options.pileCode,
      gunCode: options.gunCode,
    }
    bmsHandshakeCodec.encode({ ...header, ...options.dcProfile.handshake })
    bmsParametersCodec.encode({ ...header, ...options.dcProfile.parameters })
    bmsChargingEndCodec.encode({
      ...header,
      ...options.dcProfile.chargingEnd,
      stopSocPercent: 0,
      chargedMinutes: 0,
      outputEnergyTenths: 0,
    })
  }
  return {
    ...options,
    ratedPowerWatts: options.ratedPowerWatts ?? 10_000n,
    billingModel: options.billingModel
      ? snapshotModel(options.billingModel)
      : undefined,
    dcProfile: options.dcProfile ? ownDcProfile(options.dcProfile) : undefined,
    phase: 'idle',
    atHome: true,
    pluggedIn: false,
    emergencyStopped: false,
    pendingStop: undefined,
    transactionLedger: [],
    recentRemoteStop: undefined,
    timers: {},
    nextTimerToken: 1,
    nextAuthGeneration: 1,
  }
}

function guardTimedSuccess(
  state: GunState,
  effectiveState: GunState,
  now: number,
  timer: GunTimer,
  createdAt: number,
): Transition | undefined {
  if (now < createdAt) return rejected(state, '成功事件时间早于当前尝试创建时间')
  const registration = state.timers[timer]
  if (!registration) return rejected(state, '成功事件对应定时任务已失效')
  if (now < registration.dueAt) return undefined
  const timers = { ...effectiveState.timers }
  delete timers[timer]
  const expired = timerFired({ ...effectiveState, timers }, now, timer)
  return { ...expired, previousState: ownGunState(state) }
}

export function reduceGun(state: GunState, command: GunCommand): Transition {
  switch (command.type) {
    case 'takeGun':
      if (!state.atHome) return rejected(state, '枪已取出')
      return accepted(state, { ...state, atHome: false })
    case 'returnGun':
      if (state.atHome) return rejected(state, '枪已归位')
      return accepted(state, { ...state, atHome: true, pluggedIn: false })
    case 'setWorkAllowed':
      if (!command.allowed && state.phase === 'waiting-for-auth' && state.authAttempt) {
        return accepted(state, {
          ...state, workAllowed: false, phase: 'idle', authAttempt: undefined,
        }, [
          { type: 'cancel', timer: 'auth-deadline' },
          { type: 'event', event: { kind: 'authorization-cancelled-work-disabled', at: command.now } },
        ])
      }
      return accepted(state, { ...state, workAllowed: command.allowed })
    case 'plugIn': {
      if (state.pluggedIn) return rejected(state, '车辆已连接')
      const plugged = { ...state, atHome: false, pluggedIn: true }
      if (state.phase !== 'waiting-for-plug' || !state.startAttempt)
        return accepted(state, plugged)
      const timing = guardTimedSuccess(
        state,
        plugged,
        command.now,
        'unplugged-window',
        state.startAttempt.createdAt,
      )
      if (timing) return timing
      const unsafe = physicalStartupFailure(plugged)
      if (unsafe) {
        return terminateUnsafeAttempt(
          plugged,
          state,
          command.now,
          unsafe,
          'unplugged-window',
        )
      }
      const next = updateRemoteResponse(
        { ...plugged, phase: 'starting' as const },
        state.startAttempt.transactionId,
        1,
        0,
      )
      return accepted(state, next, [
        { type: 'cancel', timer: 'unplugged-window' },
        send(responseForAttempt(next, 1, 0)),
        {
          type: 'schedule',
          timer: 'startup-deadline',
          dueAt: command.now + 90_000,
        },
      ])
    }
    case 'unplug': {
      if (!state.pluggedIn) return rejected(state, '车辆未连接')
      const unplugged = { ...state, pluggedIn: false }
      if (state.phase === 'starting' && state.startAttempt) {
        return terminateUnsafeAttempt(
          unplugged,
          state,
          command.now,
          'unplugged',
          'startup-deadline',
        )
      }
      if (state.phase !== 'charging') return accepted(state, unplugged)
      return stopCharging(
        unplugged,
        state,
        command.now,
        'unplugged',
        command.snapshot,
      )
    }
    case 'setFault': {
      if (state.fault) return rejected(state, '故障已存在')
      const faulted = { ...state, fault: command.fault }
      if (
        (state.phase === 'waiting-for-plug' || state.phase === 'starting') &&
        state.startAttempt
      ) {
        return terminateUnsafeAttempt(
          faulted,
          state,
          command.now,
          command.fault,
          state.phase === 'waiting-for-plug'
            ? 'unplugged-window'
            : 'startup-deadline',
        )
      }
      if (state.phase !== 'charging') return accepted(state, faulted)
      const cause: StopCause =
        command.fault === 'temperature'
          ? 'temperature'
          : command.fault === 'electronic-lock'
            ? 'electronic-lock'
            : command.fault === 'module-fault'
              ? 'module-fault'
              : 'device-fault'
      return stopCharging(
        faulted,
        state,
        command.now,
        cause,
        command.snapshot,
      )
    }
    case 'clearFault':
      if (!state.fault) return rejected(state, '当前无故障')
      return accepted(state, { ...state, fault: undefined })
    case 'emergencyStop': {
      if (state.emergencyStopped) return rejected(state, '急停已触发')
      const stopped = { ...state, emergencyStopped: true }
      if (
        (state.phase === 'waiting-for-plug' || state.phase === 'starting') &&
        state.startAttempt
      ) {
        return terminateUnsafeAttempt(
          stopped,
          state,
          command.now,
          'emergency-stop',
          state.phase === 'waiting-for-plug'
            ? 'unplugged-window'
            : 'startup-deadline',
        )
      }
      if (state.phase !== 'charging') return accepted(state, stopped)
      return stopCharging(
        stopped,
        state,
        command.now,
        'emergency-stop',
        command.snapshot,
      )
    }
    case 'resetEmergencyStop':
      if (!state.emergencyStopped) return rejected(state, '急停未触发')
      return accepted(state, { ...state, emergencyStopped: false })
    case 'localStop':
      if (state.phase !== 'charging') return rejected(state, '当前未充电')
      return stopCharging(
        state,
        state,
        command.now,
        'local-stop',
        command.snapshot,
      )
    case 'remoteStart':
      return beginRemoteStart(state, command.now, command.request)
    case 'remoteStop':
      return remoteStop(
        state,
        command.now,
        command.request,
        command.snapshot,
      )
    case 'beginAuthorization':
      return beginAuthorization(
        state,
        command.now,
        command.method,
        command.request,
      )
    case 'authorizationResponse':
      if (command.generation !== state.authAttempt?.generation)
        return rejected(state, '鉴权应答代际不匹配')
      return authorizationResponse(state, command.now, command.response)
    case 'cancelAuthorization':
      if (!state.authAttempt || state.phase !== 'waiting-for-auth')
        return rejected(state, '当前未等待鉴权')
      return accepted(state, {
        ...state, phase: 'idle', authAttempt: undefined,
      }, [
        { type: 'cancel', timer: 'auth-deadline' },
        { type: 'event', event: { kind: 'authorization-cancelled', at: command.now, detail: command.reason } },
      ])
    case 'timerFired': {
      const registration = state.timers[command.timer]
      if (
        !registration ||
        registration.token !== command.token ||
        registration.dueAt !== command.dueAt ||
        command.now < registration.dueAt
      ) {
        return rejected(state, '定时任务已失效或尚未到期')
      }
      const timers = { ...state.timers }
      delete timers[command.timer]
      const consumed: GunState = { ...state, timers }
      const transition = timerFired(consumed, command.now, command.timer)
      return { ...transition, previousState: ownGunState(state) }
    }
    case 'startupFailed':
      if (!state.startAttempt || state.phase !== 'starting')
        return rejected(state, '当前不在启动流程')
      return settleAttempt(
        state,
        command.now,
        mapStartupFailureToStopReason(command.failure),
        [{ type: 'cancel', timer: 'startup-deadline' }],
      )
    case 'enterCharging': {
      if (!state.startAttempt || state.phase !== 'starting')
        return rejected(state, '当前不在启动流程')
      if (command.expectedTransactionId &&
        !state.startAttempt.transactionId.equals(command.expectedTransactionId))
        return rejected(state, '启动交易已被替换')
      const timing = guardTimedSuccess(
        state,
        state,
        command.now,
        'startup-deadline',
        state.startAttempt.createdAt,
      )
      if (timing) return timing
      const unsafe = physicalStartupFailure(state)
      if (unsafe) {
        return terminateUnsafeAttempt(
          state,
          state,
          command.now,
          unsafe,
          'startup-deadline',
        )
      }
      const chargingStartTime = protocolDate(
        command.now,
        state.startAttempt.clockOffsetMs,
        'startTime',
      )
      const next = {
        ...state,
        phase: 'charging' as const,
        startAttempt: {
          ...state.startAttempt,
          snapshot: {
            ...state.startAttempt.snapshot,
            startTime: new Date(chargingStartTime),
            endTime: new Date(chargingStartTime),
          },
        },
      }
      return accepted(state, next, [
        { type: 'cancel', timer: 'startup-deadline' },
        ...(state.pileType === 'DC' ? dcStartMessages(next) : []),
        send({ type: MessageType.REALTIME_DATA, body: realtime(next, 3) }),
      ])
    }
    case 'meterSnapshot':
      if (!state.startAttempt || state.phase !== 'charging')
        return rejected(state, '当前未充电')
      {
        const updated = stateWithSnapshot(state, command.now, command.snapshot)
        return updated
          ? accepted(state, updated)
          : rejected(state, '计费快照不满足活动订单不变量')
      }
    case 'stopCharging':
      if (state.phase !== 'charging') return rejected(state, '当前未充电')
      return stopCharging(
        state,
        state,
        command.now,
        command.cause,
        command.snapshot,
      )
    case 'finalizeSettlement': {
      if (!state.startAttempt || !state.pendingStop || state.phase !== 'settlement-pending')
        return rejected(state, '当前无待完成结算')
      if (command.now < state.pendingStop.settlementAt)
        return rejected(state, '结算接收时间早于停止请求时间')
      const deadline = state.timers['settlement-deadline']
      if (!deadline) return rejected(state, '结算截止任务已失效')
      if (command.now >= deadline.dueAt) {
        const timers = { ...state.timers }
        delete timers['settlement-deadline']
        const expired = timerFired(
          { ...state, timers },
          command.now,
          'settlement-deadline',
        )
        return { ...expired, previousState: ownGunState(state) }
      }
      const withSnapshot = stateWithSnapshot(
        state,
        state.pendingStop.settlementAt,
        command.snapshot,
      )
      if (!withSnapshot)
        return rejected(state, '最终计费快照不满足停止时刻不变量')
      const cause = state.pendingStop.cause
      const settled = settleAttempt(
        withSnapshot,
        state.pendingStop.settlementAt,
        stopReasonForCause(cause),
        [
          ...(withSnapshot.pileType === 'DC'
            ? [dcChargingEndMessage(withSnapshot)]
            : []),
          send({
            type: MessageType.REALTIME_DATA,
            body: realtime(
              withSnapshot,
              ABNORMAL_STOPS.has(cause) ? 1 : 2,
            ),
          }),
          { type: 'cancel', timer: 'settlement-deadline' },
        ],
      )
      return { ...settled, previousState: ownGunState(state) }
    }
  }
}

function beginRemoteStart(
  state: GunState,
  now: number,
  request: RemoteStartRequest,
): Transition {
  if (request.pileCode !== state.pileCode) {
    return accepted(state, state, [send(remoteResponse(request, 0, 1))])
  }
  if (request.gunCode !== state.gunCode) {
    return accepted(state, state, [send(remoteResponse(request, 0, 1))])
  }
  const seen = transactionEntry(state, request.transactionId)
  if (seen) {
    if (!matchingRemoteTransaction(seen, request)) {
      return accepted(state, state, [
        send(remoteResponse(request, 0, 2)),
        {
          type: 'event',
          event: {
            kind: 'transaction-conflict',
            at: now,
            detail: request.transactionId.toString('hex'),
          },
        },
      ])
    }
    const response = seen.remoteResponse
    if (!response) throw new Error('Remote ledger entry is missing its response')
    return accepted(state, state, [
      send(remoteResponse(request, response.result, response.failureReason)),
    ])
  }
  const failure = startupFailureForState(state)
  if (failure === 'no-billing-model') {
    return accepted(state, recordRemoteTransaction(state, request, 0, 3), [
      send(remoteResponse(request, 0, 3)),
    ])
  }
  const attempt = startAttempt(state, {
    source: 'remote',
    now,
    transactionId: request.transactionId,
    logicalCard: request.logicalCard,
    physicalCard: request.physicalCard,
    vin: '',
    balance: request.balance,
  })
  const withAttempt: GunState = {
    ...state,
    startAttempt: attempt,
    recentRemoteStop: undefined,
  }
  if (!failure) {
    const next = recordRemoteTransaction(
      { ...withAttempt, phase: 'starting' as const },
      request,
      1,
      0,
    )
    return accepted(state, next, [
      send(remoteResponse(request, 1, 0)),
      { type: 'schedule', timer: 'startup-deadline', dueAt: now + 90_000 },
    ])
  }
  const policy = remoteStartFailure(failure)
  const failureResponse = send(
    remoteResponse(request, 0, policy.failureReason),
  )
  if (
    policy.canWaitForPlug &&
    state.unpluggedStartPolicy === 'V16_WAIT_60_SECONDS'
  ) {
    return accepted(
      state,
      recordRemoteTransaction(
        { ...withAttempt, phase: 'waiting-for-plug' },
        request,
        0,
        policy.failureReason,
      ),
      [
        failureResponse,
        { type: 'schedule', timer: 'unplugged-window', dueAt: now + 60_000 },
      ],
    )
  }
  if (failure === 'already-charging') {
    return accepted(
      state,
      recordRemoteTransaction(state, request, 0, policy.failureReason),
      [
      failureResponse,
      ...failedAttemptEffects(state, attempt, now, policy.stopReason),
      ],
    )
  }
  const settled = settleAttempt(
    recordRemoteTransaction(
      withAttempt,
      request,
      0,
      policy.failureReason,
    ),
    now,
    policy.stopReason,
    [failureResponse],
  )
  return { ...settled, previousState: ownGunState(state) }
}

function remoteStop(
  state: GunState,
  now: number,
  request: RemoteStopRequest,
  snapshot: BillingSnapshot | undefined,
): Transition {
  const response = (
    result: 0 | 1,
    failureReason: 0 | 1 | 2 | 3,
  ): GunEffect =>
    send({
      type: MessageType.REMOTE_STOP_RESPONSE,
      body: {
        pileCode: request.pileCode,
        gunCode: request.gunCode,
        result,
        failureReason,
      },
    })
  if (request.pileCode !== state.pileCode)
    return accepted(state, state, [response(0, 1)])
  if (request.gunCode !== state.gunCode)
    return accepted(state, state, [response(0, 1)])
  const recent = state.recentRemoteStop
  const repeatsPendingStop =
    state.phase === 'settlement-pending' &&
    state.startAttempt !== undefined &&
    recent?.transactionId.equals(state.startAttempt.transactionId)
  const repeatsSettledStop =
    state.phase === 'idle' && state.startAttempt === undefined && recent !== undefined
  if (repeatsPendingStop || repeatsSettledStop) {
    return accepted(state, state, [response(1, 0)])
  }
  if (state.phase !== 'charging')
    return accepted(state, state, [response(0, 2)])
  const transactionId = state.startAttempt?.transactionId
  if (!transactionId) return accepted(state, state, [response(0, 3)])
  return stopCharging(
    {
      ...state,
      recentRemoteStop: {
        transactionId: copyBuffer(transactionId),
        result: 1,
        failureReason: 0,
      },
    },
    state,
    now,
    'platform-stop',
    snapshot,
    [response(1, 0)],
  )
}

function beginAuthorization(
  state: GunState,
  now: number,
  method: 'card' | 'vin',
  request: PileStartRequest,
): Transition {
  if (request.pileCode !== state.pileCode || request.gunCode !== state.gunCode)
    return rejected(state, '桩号或枪号不匹配')
  const failure = startupFailureForState(state)
  if (failure) return rejected(state, `当前不可鉴权启动：${failure}`)
  const authAttempt: AuthAttempt = {
    method,
    createdAt: now,
    generation: state.nextAuthGeneration,
    request: {
      ...request,
      physicalCard: copyBuffer(request.physicalCard),
      passwordMd5: copyBuffer(request.passwordMd5),
    },
  }
  return accepted(
    state,
    {
      ...state,
      phase: 'waiting-for-auth',
      authAttempt,
      nextAuthGeneration: state.nextAuthGeneration + 1,
    },
    [
      send({ type: MessageType.PILE_START_REQUEST, body: authAttempt.request }),
      { type: 'schedule', timer: 'auth-deadline', dueAt: now + state.authTimeoutMs },
    ],
  )
}

function authorizationResponse(
  state: GunState,
  now: number,
  response: PlatformStartResponse,
): Transition {
  const auth = state.authAttempt
  if (!auth || state.phase !== 'waiting-for-auth')
    return rejected(state, '当前未等待鉴权')
  const timing = guardTimedSuccess(
    state,
    state,
    now,
    'auth-deadline',
    auth.createdAt,
  )
  if (timing) return timing
  if (response.pileCode !== state.pileCode || response.gunCode !== state.gunCode)
    return rejected(state, '鉴权应答桩号或枪号不匹配')
  if (!state.workAllowed) {
    return accepted(
      state,
      { ...state, phase: 'idle', authAttempt: undefined },
      [
        { type: 'cancel', timer: 'auth-deadline' },
        { type: 'event', event: { kind: 'authorization-cancelled-work-disabled', at: now } },
      ],
    )
  }
  if (response.result === 0) {
    return accepted(
      state,
      { ...state, phase: 'idle', authAttempt: undefined },
      [
        { type: 'cancel', timer: 'auth-deadline' },
        {
          type: 'event',
          event: {
            kind: 'authorization-failed',
            at: now,
            detail: String(response.failureReason),
          },
        },
      ],
    )
  }
  if (!state.billingModel) return rejected(state, '当前无有效计费模型')
  if (transactionEntry(state, response.transactionId)) {
    return accepted(
      state,
      { ...state, phase: 'idle', authAttempt: undefined },
      [
        { type: 'cancel', timer: 'auth-deadline' },
        {
          type: 'event',
          event: {
            kind: 'transaction-conflict',
            at: now,
            detail: response.transactionId.toString('hex'),
          },
        },
      ],
    )
  }
  const attempt = startAttempt(state, {
    source: auth.method,
    now,
    transactionId: response.transactionId,
    logicalCard: response.logicalCard,
    physicalCard: auth.request.physicalCard,
    vin: auth.request.vin,
    balance: response.balance,
  })
  const starting = recordTransaction(
    {
      ...state,
      phase: 'starting',
      authAttempt: undefined,
      startAttempt: attempt,
      recentRemoteStop: undefined,
    },
    { transactionId: response.transactionId, source: auth.method },
  )
  const unsafe = physicalStartupFailure(starting)
  if (unsafe) {
    return terminateUnsafeAttempt(
      starting,
      state,
      now,
      unsafe,
      'auth-deadline',
    )
  }
  return accepted(
    state,
    starting,
    [
      { type: 'cancel', timer: 'auth-deadline' },
      { type: 'schedule', timer: 'startup-deadline', dueAt: now + 90_000 },
    ],
  )
}

function timerFired(
  state: GunState,
  now: number,
  timer: GunTimer,
): Transition {
  if (timer === 'auth-deadline' && state.phase === 'waiting-for-auth') {
    return accepted(
      state,
      { ...state, phase: 'idle', authAttempt: undefined },
      [
        {
          type: 'event',
          event: { kind: 'authorization-timeout', at: now },
        },
      ],
    )
  }
  if (timer === 'unplugged-window' && state.phase === 'waiting-for-plug') {
    return settleAttempt(state, now, 0x4b)
  }
  if (timer === 'startup-deadline' && state.phase === 'starting') {
    return settleAttempt(state, now, 0x65, [
      {
        type: 'event',
        event: { kind: 'startup-timeout', at: now },
      },
    ])
  }
  if (
    timer === 'settlement-deadline' &&
    state.phase === 'settlement-pending' &&
    state.pendingStop &&
    state.startAttempt
  ) {
    const snapshot = ownSnapshot(state.startAttempt.snapshot)
    snapshot.endTime = protocolDate(
      state.pendingStop.settlementAt,
      state.startAttempt.clockOffsetMs,
      'settlementDeadline.endTime',
    )
    const withSnapshot = stateWithSnapshot(
      state,
      state.pendingStop.settlementAt,
      snapshot,
    )
    if (!withSnapshot) return rejected(state, '最后可信计费快照无法完成结算')
    return settleAttempt(
      withSnapshot,
      state.pendingStop.settlementAt,
      stopReasonForCause(state.pendingStop.cause),
      [
        ...(withSnapshot.pileType === 'DC'
          ? [dcChargingEndMessage(withSnapshot)]
          : []),
        send({
          type: MessageType.REALTIME_DATA,
          body: realtime(
            withSnapshot,
            ABNORMAL_STOPS.has(state.pendingStop.cause) ? 1 : 2,
          ),
        }),
        {
          type: 'event',
          event: { kind: 'settlement-timeout', at: now },
        },
      ],
    )
  }
  return rejected(state, '定时任务与当前状态不匹配')
}

function stopCharging(
  effectiveState: GunState,
  previousState: GunState,
  now: number,
  cause: StopCause,
  snapshot: BillingSnapshot | undefined,
  leadingEffects: readonly GunEffect[] = [],
): Transition {
  const attempt = effectiveState.startAttempt
  if (!attempt) return rejected(previousState, '当前无启动尝试')
  const lastSnapshotAt =
    attempt.snapshot.endTime.getTime() - attempt.clockOffsetMs
  const settlementAt = Math.max(now, attempt.createdAt, lastSnapshotAt)
  const withSnapshot = stateWithSnapshot(effectiveState, settlementAt, snapshot)
  if (!withSnapshot) {
    const abnormal = ABNORMAL_STOPS.has(cause)
    const immediateProtocolEffects = [
      ...(effectiveState.pileType === 'DC'
        ? [dcChargerStopMessage(effectiveState, cause)]
        : []),
      send({
        type: MessageType.REALTIME_DATA,
        body: realtime(effectiveState, abnormal ? 1 : 2),
      }),
    ]
    return accepted(
      previousState,
      {
        ...effectiveState,
        phase: 'settlement-pending',
        pendingStop: { cause, requestedAt: now, settlementAt },
      },
      [
        ...leadingEffects,
        ...immediateProtocolEffects,
        {
          type: 'event',
          event: {
            kind: 'settlement-pending',
            at: now,
            detail: cause,
          },
        },
        {
          type: 'schedule',
          timer: 'settlement-deadline',
          dueAt: settlementAt + 30_000,
        },
      ],
    )
  }
  effectiveState = withSnapshot
  const reason = stopReasonForCause(cause)
  const abnormal = ABNORMAL_STOPS.has(cause)
  const status = abnormal ? 1 : 2
  const protocolEffects = [
    ...(effectiveState.pileType === 'DC'
      ? dcStopMessages(effectiveState, cause)
      : []),
    send({
      type: MessageType.REALTIME_DATA,
      body: realtime(effectiveState, status),
    }),
  ]
  const settled = settleAttempt(effectiveState, settlementAt, reason, [
    ...leadingEffects,
    ...protocolEffects,
  ])
  return { ...settled, previousState: ownGunState(previousState) }
}
