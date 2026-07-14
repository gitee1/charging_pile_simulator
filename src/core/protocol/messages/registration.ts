import { Buffer } from 'node:buffer'

import {
  decodeAscii,
  decodeBcd,
  encodeAscii,
  encodeBcd,
  readUIntLE,
  writeUIntLE,
} from '../bytes'
import {
  assertBodyLength,
  assertEnum,
  assertUint8,
  decodeField,
  invalidField,
  MessageType,
  type BillingModelBody,
  type BillingModelRequest,
  type BillingModelResponse,
  type BillingModelVerifyRequest,
  type BillingModelVerifyResponse,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type LoginRequest,
  type LoginResponse,
  type MessageCodec,
  type PeriodValue,
} from '../message-types'

const MODEL_BODY_LENGTH = 90
const RATE_FIELDS = [
  'sharpElectricityRate',
  'sharpServiceRate',
  'peakElectricityRate',
  'peakServiceRate',
  'flatElectricityRate',
  'flatServiceRate',
  'valleyElectricityRate',
  'valleyServiceRate',
] as const

function bcd(
  body: Buffer,
  offset: number,
  bytes: number,
  field: string,
): string {
  return decodeField(field, () =>
    decodeBcd(body.subarray(offset, offset + bytes)),
  )
}

function encodedBcd(value: string, bytes: number, field: string): Buffer {
  return decodeField(field, () => encodeBcd(value, bytes))
}

function enumValue<T extends number>(
  value: number,
  accepted: readonly T[],
  field: string,
): T {
  assertEnum(value, accepted, field)
  return value as T
}

function exactBodyCodec<T>(
  type: number,
  length: number,
  operations: {
    decode(body: Buffer): T
    encode(message: T): Buffer
  },
): MessageCodec<T> {
  return {
    type,
    decode(body) {
      assertBodyLength(body, length)
      return operations.decode(body)
    },
    encode(message) {
      return decodeField('message', () => {
        const body = operations.encode(message)
        assertBodyLength(body, length)
        return body
      })
    },
  }
}

export const loginRequestCodec = exactBodyCodec<LoginRequest>(
  MessageType.LOGIN_REQUEST,
  30,
  {
    decode: (body) => ({
      pileCode: bcd(body, 0, 7, 'pileCode'),
      pileType: enumValue(body[7], [0, 1], 'pileType'),
      gunCount: body[8],
      protocolVersion: body[9],
      programVersion: decodeField('programVersion', () =>
        decodeAscii(body.subarray(10, 18)),
      ),
      networkType: enumValue(body[18], [0, 1, 2, 3], 'networkType'),
      sim: bcd(body, 19, 10, 'sim'),
      carrier: enumValue(body[29], [0, 2, 3, 4], 'carrier'),
    }),
    encode: (message) => {
      assertEnum(message.pileType, [0, 1], 'pileType')
      assertUint8(message.gunCount, 'gunCount')
      assertUint8(message.protocolVersion, 'protocolVersion')
      assertEnum(message.networkType, [0, 1, 2, 3], 'networkType')
      assertEnum(message.carrier, [0, 2, 3, 4], 'carrier')
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        Buffer.from([
          message.pileType,
          message.gunCount,
          message.protocolVersion,
        ]),
        decodeField('programVersion', () =>
          encodeAscii(message.programVersion, 8),
        ),
        Buffer.from([message.networkType]),
        encodedBcd(message.sim, 10, 'sim'),
        Buffer.from([message.carrier]),
      ])
    },
  },
)

export const loginResponseCodec = exactBodyCodec<LoginResponse>(
  MessageType.LOGIN_RESPONSE,
  8,
  {
    decode: (body) => ({
      pileCode: bcd(body, 0, 7, 'pileCode'),
      result: enumValue(body[7], [0, 1], 'result'),
    }),
    encode: (message) => {
      assertEnum(message.result, [0, 1], 'result')
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        Buffer.from([message.result]),
      ])
    },
  },
)

export const heartbeatRequestCodec = exactBodyCodec<HeartbeatRequest>(
  MessageType.HEARTBEAT_REQUEST,
  9,
  {
    decode: (body) => ({
      pileCode: bcd(body, 0, 7, 'pileCode'),
      gunCode: bcd(body, 7, 1, 'gunCode'),
      gunStatus: enumValue(body[8], [0, 1], 'gunStatus'),
    }),
    encode: (message) => {
      assertEnum(message.gunStatus, [0, 1], 'gunStatus')
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        encodedBcd(message.gunCode, 1, 'gunCode'),
        Buffer.from([message.gunStatus]),
      ])
    },
  },
)

export const heartbeatResponseCodec = exactBodyCodec<HeartbeatResponse>(
  MessageType.HEARTBEAT_RESPONSE,
  9,
  {
    decode: (body) => ({
      pileCode: bcd(body, 0, 7, 'pileCode'),
      gunCode: bcd(body, 7, 1, 'gunCode'),
      response: enumValue(body[8], [0], 'response'),
    }),
    encode: (message) => {
      assertEnum(message.response, [0], 'response')
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        encodedBcd(message.gunCode, 1, 'gunCode'),
        Buffer.from([message.response]),
      ])
    },
  },
)

export const billingModelVerifyRequestCodec =
  exactBodyCodec<BillingModelVerifyRequest>(
    MessageType.BILLING_MODEL_VERIFY_REQUEST,
    9,
    {
      decode: (body) => ({
        pileCode: bcd(body, 0, 7, 'pileCode'),
        modelCode: bcd(body, 7, 2, 'modelCode'),
      }),
      encode: (message) =>
        Buffer.concat([
          encodedBcd(message.pileCode, 7, 'pileCode'),
          encodedBcd(message.modelCode, 2, 'modelCode'),
        ]),
    },
  )

export const billingModelVerifyResponseCodec =
  exactBodyCodec<BillingModelVerifyResponse>(
    MessageType.BILLING_MODEL_VERIFY_RESPONSE,
    10,
    {
      decode: (body) => ({
        pileCode: bcd(body, 0, 7, 'pileCode'),
        modelCode: bcd(body, 7, 2, 'modelCode'),
        result: enumValue(body[9], [0, 1], 'result'),
      }),
      encode: (message) => {
        assertEnum(message.result, [0, 1], 'result')
        return Buffer.concat([
          encodedBcd(message.pileCode, 7, 'pileCode'),
          encodedBcd(message.modelCode, 2, 'modelCode'),
          Buffer.from([message.result]),
        ])
      },
    },
  )

export const billingModelRequestCodec = exactBodyCodec<BillingModelRequest>(
  MessageType.BILLING_MODEL_REQUEST,
  7,
  {
    decode: (body) => ({ pileCode: bcd(body, 0, 7, 'pileCode') }),
    encode: (message) => encodedBcd(message.pileCode, 7, 'pileCode'),
  },
)

export function decodeBillingModelBody(body: Buffer): BillingModelBody {
  assertBodyLength(body, MODEL_BODY_LENGTH)
  const periods = Array.from(body.subarray(42, 90))
  if (!periods.every(isPeriodValue)) {
    invalidField('periods')
  }
  const message: BillingModelBody = {
    pileCode: bcd(body, 0, 7, 'pileCode'),
    modelCode: bcd(body, 7, 2, 'modelCode'),
    sharpElectricityRate: 0n,
    sharpServiceRate: 0n,
    peakElectricityRate: 0n,
    peakServiceRate: 0n,
    flatElectricityRate: 0n,
    flatServiceRate: 0n,
    valleyElectricityRate: 0n,
    valleyServiceRate: 0n,
    lossPercent: body[41],
    periods,
  }
  RATE_FIELDS.forEach((field, index) => {
    message[field] = readUIntLE(body, 9 + index * 4, 4)
  })
  return message
}

function isPeriodValue(value: number): value is PeriodValue {
  return Number.isInteger(value) && value >= 0 && value <= 3
}

export function encodeBillingModelBody(message: BillingModelBody): Buffer {
  if (
    message.periods.length !== 48 ||
    !message.periods.every(isPeriodValue)
  ) {
    invalidField('periods')
  }
  assertUint8(message.lossPercent, 'lossPercent')
  const rates = RATE_FIELDS.map((field) =>
    decodeField(field, () => writeUIntLE(message[field], 4)),
  )
  return Buffer.concat([
    encodedBcd(message.pileCode, 7, 'pileCode'),
    encodedBcd(message.modelCode, 2, 'modelCode'),
    ...rates,
    Buffer.from([message.lossPercent]),
    Buffer.from(message.periods),
  ])
}

export const billingModelResponseCodec = exactBodyCodec<BillingModelResponse>(
  MessageType.BILLING_MODEL_RESPONSE,
  MODEL_BODY_LENGTH,
  { decode: decodeBillingModelBody, encode: encodeBillingModelBody },
)
