import { Buffer } from 'node:buffer'

export const MessageType = {
  LOGIN_REQUEST: 0x01,
  LOGIN_RESPONSE: 0x02,
  HEARTBEAT_REQUEST: 0x03,
  HEARTBEAT_RESPONSE: 0x04,
  BILLING_MODEL_VERIFY_REQUEST: 0x05,
  BILLING_MODEL_VERIFY_RESPONSE: 0x06,
  BILLING_MODEL_REQUEST: 0x09,
  BILLING_MODEL_RESPONSE: 0x0a,
  PILE_BALANCE_RESPONSE: 0x41,
  PLATFORM_BALANCE_UPDATE: 0x42,
  WORK_RESPONSE: 0x51,
  WORK_SETTING: 0x52,
  TIME_RESPONSE: 0x55,
  TIME_SETTING: 0x56,
  BILLING_MODEL_SETTING_RESPONSE: 0x57,
  BILLING_MODEL_SETTING: 0x58,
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
declare const gunCodeBrand: unique symbol
declare const modelCodeBrand: unique symbol
declare const rawRateBrand: unique symbol
declare const lossPercentBrand: unique symbol
declare const gunCountBrand: unique symbol

export type PileCode = string & { readonly [pileCodeBrand]: true }
export type GunCode = string & { readonly [gunCodeBrand]: true }
export type ModelCode = string & { readonly [modelCodeBrand]: true }
export type RawRate = bigint & { readonly [rawRateBrand]: true }
export type LossPercent = number & { readonly [lossPercentBrand]: true }
export type GunCount = number & { readonly [gunCountBrand]: true }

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

export interface TimeMessage {
  pileCode: PileCode
  time: Date
}

export type TimeSetting = TimeMessage
export type TimeResponse = TimeMessage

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
