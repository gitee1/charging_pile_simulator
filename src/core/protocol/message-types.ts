import { Buffer } from 'node:buffer'
import type { PlatformQrCodeType } from '../../shared/qr-code'

export const MessageType = {
  LOGIN_REQUEST: 0x01,
  LOGIN_RESPONSE: 0x02,
  HEARTBEAT_REQUEST: 0x03,
  HEARTBEAT_RESPONSE: 0x04,
  BILLING_MODEL_VERIFY_REQUEST: 0x05,
  BILLING_MODEL_VERIFY_RESPONSE: 0x06,
  BILLING_MODEL_REQUEST: 0x09,
  BILLING_MODEL_RESPONSE: 0x0a,
  REALTIME_REQUEST: 0x12,
  REALTIME_DATA: 0x13,
  BMS_HANDSHAKE: 0x15,
  BMS_PARAMETERS: 0x17,
  BMS_CHARGING_END: 0x19,
  BMS_ERROR: 0x1b,
  BMS_STOP: 0x1d,
  CHARGER_STOP: 0x21,
  BMS_DEMAND: 0x23,
  BMS_INFORMATION: 0x25,
  PILE_START_REQUEST: 0x31,
  PLATFORM_START_RESPONSE: 0x32,
  REMOTE_START_RESPONSE: 0x33,
  REMOTE_START_REQUEST: 0x34,
  REMOTE_STOP_RESPONSE: 0x35,
  REMOTE_STOP_REQUEST: 0x36,
  TRANSACTION_RECORD: 0x3b,
  TRANSACTION_CONFIRMATION: 0x40,
  PILE_BALANCE_RESPONSE: 0x41,
  PLATFORM_BALANCE_UPDATE: 0x42,
  WORK_RESPONSE: 0x51,
  WORK_SETTING: 0x52,
  TIME_RESPONSE: 0x55,
  TIME_SETTING: 0x56,
  BILLING_MODEL_SETTING_RESPONSE: 0x57,
  BILLING_MODEL_SETTING: 0x58,
  // Weipai Cloud extension, not part of YKC V1.6.
  QR_CODE_SETTING: 0xf0,
  QR_CODE_RESPONSE: 0xf1,
} as const

export type MessageTypeValue = (typeof MessageType)[keyof typeof MessageType]

export interface MessageCodec<T> {
  readonly type: number
  decode(body: Buffer): T
  encode(message: T): Buffer
}

export type MessageErrorCode = 'INVALID_BODY_LENGTH' | 'INVALID_FIELD'

export interface MessageValidationContext {
  field?: string
  actualLength?: number
  expectedLength?: number
  actual?: unknown
  cause?: unknown
}

export class MessageValidationError extends Error {
  readonly category = 'message' as const

  constructor(
    readonly code: MessageErrorCode,
    message: string,
    context: MessageValidationContext = {},
  ) {
    super(
      message,
      context.cause === undefined ? undefined : { cause: context.cause },
    )
    this.name = 'MessageValidationError'
    this.field = context.field
    this.actualLength = context.actualLength
    this.expectedLength = context.expectedLength
    this.actual = context.actual
  }

  readonly field?: string
  readonly actualLength?: number
  readonly expectedLength?: number
  readonly actual?: unknown
}

declare const pileCodeBrand: unique symbol
declare const twoWheelPileCodeBrand: unique symbol
declare const gunCodeBrand: unique symbol
declare const modelCodeBrand: unique symbol
declare const rawRateBrand: unique symbol
declare const lossPercentBrand: unique symbol
declare const gunCountBrand: unique symbol
declare const logicalCardBrand: unique symbol

export type PileCode = string & { readonly [pileCodeBrand]: true }
export type TwoWheelPileCode = string & { readonly [twoWheelPileCodeBrand]: true }
export type GunCode = string & { readonly [gunCodeBrand]: true }
export type ModelCode = string & { readonly [modelCodeBrand]: true }
export type RawRate = bigint & { readonly [rawRateBrand]: true }
export type LossPercent = number & { readonly [lossPercentBrand]: true }
export type GunCount = number & { readonly [gunCountBrand]: true }
export type LogicalCard = string & { readonly [logicalCardBrand]: true }

function validateDigitCode(value: string, digits: number, field: string): void {
  if (
    typeof value !== 'string' ||
    value.length !== digits ||
    !/^\d+$/.test(value)
  ) {
    invalidField(field, value)
  }
}

export function createPileCode(value: string): PileCode {
  validateDigitCode(value, 14, 'pileCode')
  return value as PileCode
}

export function createTwoWheelPileCode(value: string): TwoWheelPileCode {
  validateDigitCode(value, 16, 'twoWheelPileCode')
  return value as TwoWheelPileCode
}

export function createGunCode(value: string): GunCode {
  validateDigitCode(value, 2, 'gunCode')
  return value as GunCode
}

export function createModelCode(value: string): ModelCode {
  validateDigitCode(value, 4, 'modelCode')
  return value as ModelCode
}

export function createRawRate(value: bigint, field = 'rate'): RawRate {
  if (typeof value !== 'bigint' || value < 0n || value > 0xffff_ffffn) {
    invalidField(field, value)
  }
  return value as RawRate
}

export function createLossPercent(value: number): LossPercent {
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    invalidField('lossPercent', value)
  }
  return value as LossPercent
}

export function createGunCount(value: number): GunCount {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    invalidField('gunCount', value)
  }
  return value as GunCount
}

export function createLogicalCard(value: string): LogicalCard {
  validateDigitCode(value, 16, 'logicalCard')
  return value as LogicalCard
}

export interface LoginRequest {
  pileCode: PileCode
  pileType: 0 | 1
  gunCount: GunCount
  protocolVersion: number
  programVersion: string
  networkType: 0 | 1 | 2 | 3
  sim: string
  carrier: 0 | 2 | 3 | 4
}

export interface LoginResponse {
  pileCode: PileCode
  result: 0 | 1
}

export interface HeartbeatRequest {
  pileCode: PileCode
  gunCode: GunCode
  gunStatus: 0 | 1
}

export interface HeartbeatResponse {
  pileCode: PileCode
  gunCode: GunCode
  response: 0
}

export interface BillingModelVerifyRequest {
  pileCode: PileCode
  modelCode: ModelCode
}

export interface BillingModelVerifyResponse extends BillingModelVerifyRequest {
  result: 0 | 1
}

export interface BillingModelRequest {
  pileCode: PileCode
}

export interface BillingModelBody {
  pileCode: PileCode
  modelCode: ModelCode
  sharpElectricityRate: RawRate
  sharpServiceRate: RawRate
  peakElectricityRate: RawRate
  peakServiceRate: RawRate
  flatElectricityRate: RawRate
  flatServiceRate: RawRate
  valleyElectricityRate: RawRate
  valleyServiceRate: RawRate
  lossPercent: LossPercent
  periods: PeriodValue[]
}

export type BillingModelResponse = BillingModelBody
export type BillingModelSetting = BillingModelBody

export type PeriodValue = 0 | 1 | 2 | 3

export interface PlatformBalanceUpdate {
  pileCode: PileCode
  gunCode: GunCode
  physicalCard: Buffer
  balance: bigint
}

export interface PileBalanceResponse {
  pileCode: PileCode
  physicalCard: Buffer
  result: 0 | 1 | 2
}

export interface WorkSetting {
  pileCode: PileCode
  permission: 0 | 1
  powerPercent: number
}

export interface ResultResponse {
  pileCode: PileCode
  result: 0 | 1
}

export type WorkResponse = ResultResponse
export type BillingModelSettingResponse = ResultResponse
export type QrCodeResponse = ResultResponse

export interface QrCodeSetting {
  pileCode: PileCode
  qrType: PlatformQrCodeType
  prefix: string
}

export interface TimeMessage {
  pileCode: PileCode
  time: Date
}

export type TimeSetting = TimeMessage
export type TimeResponse = TimeMessage

export interface RealtimeRequest {
  pileCode: PileCode
  gunCode: GunCode
}

export interface PileStartRequest extends RealtimeRequest {
  startMethod: 1 | 2 | 3
  passwordRequired: 0 | 1
  physicalCard: Buffer
  passwordMd5: Buffer
  vin: string
}

export interface PlatformStartResponse extends TransactionMessage {
  logicalCard: LogicalCard
  balance: bigint
  result: 0 | 1
  failureReason: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11
}

export interface RemoteStartRequest extends TransactionMessage {
  logicalCard: LogicalCard
  physicalCard: Buffer
  balance: bigint
}

export interface RemoteStartResponse extends TransactionMessage {
  result: 0 | 1
  failureReason: 0 | 1 | 2 | 3 | 4 | 5
}

export type RemoteStopRequest = RealtimeRequest

export interface RemoteStopResponse extends RealtimeRequest {
  result: 0 | 1
  failureReason: 0 | 1 | 2 | 3
}

export interface TransactionTariffBucket {
  priceHundredThousandths: bigint
  energyTenThousandths: bigint
  lossEnergyTenThousandths: bigint
  amountTenThousandths: bigint
}

export type StopReason =
  | 0x00
  | 0x40
  | 0x41
  | 0x42
  | 0x43
  | 0x44
  | 0x45
  | 0x46
  | 0x47
  | 0x48
  | 0x49
  | 0x4a
  | 0x4b
  | 0x4c
  | 0x4d
  | 0x4e
  | 0x4f
  | 0x50
  | 0x51
  | 0x52
  | 0x53
  | 0x54
  | 0x55
  | 0x56
  | 0x57
  | 0x58
  | 0x59
  | 0x5a
  | 0x5b
  | 0x5c
  | 0x5d
  | 0x5e
  | 0x5f
  | 0x60
  | 0x61
  | 0x62
  | 0x63
  | 0x64
  | 0x65
  | 0x66
  | 0x67
  | 0x68
  | 0x69
  | 0x6a
  | 0x6b
  | 0x6c
  | 0x6d
  | 0x6e
  | 0x6f
  | 0x70
  | 0x71
  | 0x72
  | 0x73
  | 0x74
  | 0x75
  | 0x76
  | 0x77
  | 0x78
  | 0x79
  | 0x7a
  | 0x7b
  | 0x7c
  | 0x7d
  | 0x7e
  | 0x7f
  | 0x80
  | 0x81
  | 0x82
  | 0x83
  | 0x84
  | 0x85
  | 0x86
  | 0x87
  | 0x88
  | 0x89
  | 0x8a
  | 0x8b
  | 0x8c
  | 0x8d
  | 0x8e
  | 0x8f
  | 0x90

export interface TransactionRecord extends TransactionMessage {
  startTime: Date
  endTime: Date
  sharp: TransactionTariffBucket
  peak: TransactionTariffBucket
  flat: TransactionTariffBucket
  valley: TransactionTariffBucket
  meterStartTenThousandths: bigint
  meterEndTenThousandths: bigint
  totalEnergyTenThousandths: bigint
  totalLossEnergyTenThousandths: bigint
  totalAmountTenThousandths: bigint
  vin: string
  transactionType: 1 | 2 | 4 | 5
  transactionTime: Date
  stopReason: StopReason
  physicalCard: Buffer
}

export interface TransactionConfirmation {
  transactionId: Buffer
  result: 0 | 1
}

export interface HardwareFaults {
  emergencyStop: boolean
  noRectifierModule: boolean
  outletOvertemperature: boolean
  acSurgeProtection: boolean
  dc20Communication: boolean
  fc08Communication: boolean
  meterCommunication: boolean
  cardReaderCommunication: boolean
  rc10Communication: boolean
  fanControlBoard: boolean
  dcFuse: boolean
  highVoltageContactor: boolean
  doorOpen: boolean
}

export interface TransactionMessage extends RealtimeRequest {
  transactionId: Buffer
}

export interface RealtimeData extends TransactionMessage {
  status: 0 | 1 | 2 | 3
  gunAtHome: 0 | 1 | 2
  pluggedIn: 0 | 1
  outputVoltageTenths: number
  outputCurrentTenths: number
  gunTemperatureCelsius: number
  gunCableCode: bigint
  socPercent: number
  batteryMaxTemperatureCelsius: number
  chargedMinutes: number
  remainingMinutes: number
  energyTenThousandths: bigint
  lossEnergyTenThousandths: bigint
  amountTenThousandths: bigint
  hardwareFaults: HardwareFaults
}

export interface BmsHandshake extends TransactionMessage {
  bmsProtocolVersion: Buffer
  batteryType: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 255
  ratedCapacityTenthsAh: number
  ratedTotalVoltageTenths: number
  manufacturer: string
  batteryPackSerial: Buffer
  manufactureYear: number
  manufactureMonth: number
  manufactureDay: number
  chargeCount: bigint
  property: 0 | 1
  vin: string
  softwareVersion: Buffer
}

export interface BmsParameters extends TransactionMessage {
  maxCellVoltageHundredths: number
  maxChargeCurrentTenths: number
  nominalEnergyTenths: number
  maxTotalVoltageTenths: number
  maxTemperatureCelsius: number
  socTenthsPercent: number
  currentBatteryVoltageRaw: number
  chargerMaxOutputVoltageTenths: number
  chargerMinOutputVoltageTenths: number
  chargerMaxOutputCurrentTenths: number
  chargerMinOutputCurrentTenths: number
}

export interface BmsChargingEnd extends TransactionMessage {
  stopSocPercent: number
  minCellVoltageHundredths: number
  maxCellVoltageHundredths: number
  minBatteryTemperatureCelsius: number
  maxBatteryTemperatureCelsius: number
  chargedMinutes: number
  outputEnergyTenths: number
  chargerNumber: bigint
}

export type TwoBitStatus = 0 | 1 | 2

export interface BmsError extends TransactionMessage {
  chargerIdentification00Timeout: TwoBitStatus
  chargerIdentificationAaTimeout: TwoBitStatus
  chargerTimeSyncOrCapabilityTimeout: TwoBitStatus
  chargerReadyTimeout: TwoBitStatus
  chargerStatusTimeout: TwoBitStatus
  chargerStopTimeout: TwoBitStatus
  chargerStatisticsTimeout: TwoBitStatus
  bmsOtherStatusBits: number
  bmsVehicleIdentificationTimeout: TwoBitStatus
  bmsChargingParametersTimeout: TwoBitStatus
  bmsReadyTimeout: TwoBitStatus
  bmsStatusTimeout: TwoBitStatus
  bmsDemandTimeout: TwoBitStatus
  bmsStopTimeout: TwoBitStatus
  bmsStatisticsTimeout: TwoBitStatus
  chargerOtherStatusBits: number
}

export interface BmsStop extends TransactionMessage {
  socTargetReached: TwoBitStatus
  totalVoltageTargetReached: TwoBitStatus
  cellVoltageTargetReached: TwoBitStatus
  chargerInitiatedStop: TwoBitStatus
  insulationFault: TwoBitStatus
  outputConnectorOvertemperatureFault: TwoBitStatus
  bmsOrConnectorOvertemperatureFault: TwoBitStatus
  chargingConnectorFault: TwoBitStatus
  batteryOvertemperatureFault: TwoBitStatus
  highVoltageRelayFault: TwoBitStatus
  voltageDetectionPoint2Fault: TwoBitStatus
  otherFault: TwoBitStatus
  overcurrentError: TwoBitStatus
  abnormalVoltageError: TwoBitStatus
}

export interface ChargerStop extends TransactionMessage {
  conditionReached: TwoBitStatus
  manualStop: TwoBitStatus
  faultStop: TwoBitStatus
  bmsInitiatedStop: TwoBitStatus
  chargerOvertemperatureFault: TwoBitStatus
  chargingConnectorFault: TwoBitStatus
  chargerInternalOvertemperatureFault: TwoBitStatus
  energyTransferFault: TwoBitStatus
  emergencyStopFault: TwoBitStatus
  otherFault: TwoBitStatus
  currentMismatchError: TwoBitStatus
  abnormalVoltageError: TwoBitStatus
}

export interface BmsDemand extends TransactionMessage {
  requestedVoltageTenths: number
  requestedCurrentTenths: number
  chargingMode: 1 | 2
  measuredVoltageTenths: number
  measuredCurrentTenths: number
  maxCellVoltageHundredths: number
  maxCellVoltageGroup: number
  socPercent: number
  remainingMinutes: number
  chargerOutputVoltageTenths: number
  chargerOutputCurrentTenths: number
  chargedMinutes: number
}

export interface BmsInformation extends TransactionMessage {
  maxCellVoltageNumber: number
  maxBatteryTemperatureCelsius: number
  maxTemperaturePoint: number
  minBatteryTemperatureCelsius: number
  minTemperaturePoint: number
  cellVoltageStatus: TwoBitStatus
  socStatus: TwoBitStatus
  chargingOvercurrentStatus: TwoBitStatus
  batteryOvertemperatureStatus: TwoBitStatus
  insulationStatus: TwoBitStatus
  outputConnectorStatus: TwoBitStatus
  chargingPermission: 0 | 1
}

export function invalidBodyLength(actual: number, expected: number): never {
  throw new MessageValidationError(
    'INVALID_BODY_LENGTH',
    `Message body must be exactly ${expected} bytes; received ${actual}`,
    { actualLength: actual, expectedLength: expected },
  )
}

export function invalidField(
  field: string,
  actual?: unknown,
  cause?: unknown,
): never {
  throw new MessageValidationError(
    'INVALID_FIELD',
    `Message field ${field} is invalid`,
    { field, actual, cause },
  )
}

export function assertBodyLength(body: Buffer, expected: number): void {
  if (!Buffer.isBuffer(body) || body.length !== expected) {
    invalidBodyLength(Buffer.isBuffer(body) ? body.length : -1, expected)
  }
}

export function decodeField<T>(field: string, decode: () => T): T {
  try {
    return decode()
  } catch (error) {
    if (error instanceof MessageValidationError) {
      throw error
    }
    invalidField(field, undefined, error)
  }
}

export function assertUint8(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    invalidField(field, value)
  }
}

export function assertEnum(
  value: number,
  accepted: readonly number[],
  field: string,
): void {
  if (!accepted.includes(value)) {
    invalidField(field, value)
  }
}
