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

export interface MessageCodec<T> {
  readonly type: number
  decode(body: Buffer): T
  encode(message: T): Buffer
}

export type MessageErrorCode = 'INVALID_BODY_LENGTH' | 'INVALID_FIELD'

export class MessageValidationError extends Error {
  readonly category = 'message' as const

  constructor(
    readonly code: MessageErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'MessageValidationError'
  }
}

export interface LoginRequest {
  pileCode: string
  pileType: 0 | 1
  gunCount: number
  protocolVersion: number
  programVersion: string
  networkType: 0 | 1 | 2 | 3
  sim: string
  carrier: 0 | 2 | 3 | 4
}

export interface LoginResponse {
  pileCode: string
  result: 0 | 1
}

export interface HeartbeatRequest {
  pileCode: string
  gunCode: string
  gunStatus: 0 | 1
}

export interface HeartbeatResponse {
  pileCode: string
  gunCode: string
  response: 0
}

export interface BillingModelVerifyRequest {
  pileCode: string
  modelCode: string
}

export interface BillingModelVerifyResponse extends BillingModelVerifyRequest {
  result: 0 | 1
}

export interface BillingModelRequest {
  pileCode: string
}

export interface BillingModelBody {
  pileCode: string
  modelCode: string
  sharpElectricityRate: bigint
  sharpServiceRate: bigint
  peakElectricityRate: bigint
  peakServiceRate: bigint
  flatElectricityRate: bigint
  flatServiceRate: bigint
  valleyElectricityRate: bigint
  valleyServiceRate: bigint
  lossPercent: number
  periods: PeriodValue[]
}

export type BillingModelResponse = BillingModelBody
export type BillingModelSetting = BillingModelBody

export type PeriodValue = 0 | 1 | 2 | 3

export interface PlatformBalanceUpdate {
  pileCode: string
  gunCode: string
  physicalCard: Buffer
  balance: bigint
}

export interface PileBalanceResponse {
  pileCode: string
  physicalCard: Buffer
  result: 0 | 1 | 2
}

export interface WorkSetting {
  pileCode: string
  permission: 0 | 1
  powerPercent: number
}

export interface ResultResponse {
  pileCode: string
  result: 0 | 1
}

export type WorkResponse = ResultResponse
export type BillingModelSettingResponse = ResultResponse

export interface TimeMessage {
  pileCode: string
  time: Date
}

export type TimeSetting = TimeMessage
export type TimeResponse = TimeMessage

export type TypedMessage =
  | { type: typeof MessageType.LOGIN_REQUEST; message: LoginRequest }
  | { type: typeof MessageType.LOGIN_RESPONSE; message: LoginResponse }
  | { type: typeof MessageType.HEARTBEAT_REQUEST; message: HeartbeatRequest }
  | { type: typeof MessageType.HEARTBEAT_RESPONSE; message: HeartbeatResponse }
  | {
      type: typeof MessageType.BILLING_MODEL_VERIFY_REQUEST
      message: BillingModelVerifyRequest
    }
  | {
      type: typeof MessageType.BILLING_MODEL_VERIFY_RESPONSE
      message: BillingModelVerifyResponse
    }
  | {
      type: typeof MessageType.BILLING_MODEL_REQUEST
      message: BillingModelRequest
    }
  | {
      type: typeof MessageType.BILLING_MODEL_RESPONSE
      message: BillingModelResponse
    }
  | {
      type: typeof MessageType.PILE_BALANCE_RESPONSE
      message: PileBalanceResponse
    }
  | {
      type: typeof MessageType.PLATFORM_BALANCE_UPDATE
      message: PlatformBalanceUpdate
    }
  | { type: typeof MessageType.WORK_RESPONSE; message: WorkResponse }
  | { type: typeof MessageType.WORK_SETTING; message: WorkSetting }
  | { type: typeof MessageType.TIME_RESPONSE; message: TimeResponse }
  | { type: typeof MessageType.TIME_SETTING; message: TimeSetting }
  | {
      type: typeof MessageType.BILLING_MODEL_SETTING_RESPONSE
      message: BillingModelSettingResponse
    }
  | {
      type: typeof MessageType.BILLING_MODEL_SETTING
      message: BillingModelSetting
    }

export type DecodedMessage =
  | (TypedMessage & { kind: 'known' })
  | { kind: 'unknown'; type: number; body: Buffer }

export function invalidBodyLength(actual: number, expected: number): never {
  throw new MessageValidationError(
    'INVALID_BODY_LENGTH',
    `Message body must be exactly ${expected} bytes; received ${actual}`,
  )
}

export function invalidField(field: string, cause?: unknown): never {
  throw new MessageValidationError(
    'INVALID_FIELD',
    `Message field ${field} is invalid`,
    cause instanceof Error ? { cause } : undefined,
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
    invalidField(field, error)
  }
}

export function assertUint8(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    invalidField(field)
  }
}

export function assertEnum(
  value: number,
  accepted: readonly number[],
  field: string,
): void {
  if (!accepted.includes(value)) {
    invalidField(field)
  }
}
