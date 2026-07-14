import { Buffer } from 'node:buffer'

import {
  decodeBcd,
  decodeCp56Time2a,
  encodeBcd,
  encodeCp56Time2a,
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
  type BillingModelSetting,
  type BillingModelSettingResponse,
  type MessageCodec,
  type PileBalanceResponse,
  type PlatformBalanceUpdate,
  type TimeResponse,
  type TimeSetting,
  type WorkResponse,
  type WorkSetting,
} from '../message-types'
import { decodeBillingModelBody, encodeBillingModelBody } from './registration'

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

export const platformBalanceUpdateCodec = exactBodyCodec<PlatformBalanceUpdate>(
  MessageType.PLATFORM_BALANCE_UPDATE,
  20,
  {
    decode: (body) => ({
      pileCode: bcd(body, 0, 7, 'pileCode'),
      gunCode: bcd(body, 7, 1, 'gunCode'),
      physicalCard: Buffer.from(body.subarray(8, 16)),
      balance: readUIntLE(body, 16, 4),
    }),
    encode: (message) => {
      if (
        !Buffer.isBuffer(message.physicalCard) ||
        message.physicalCard.length !== 8
      ) {
        invalidField('physicalCard')
      }
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        encodedBcd(message.gunCode, 1, 'gunCode'),
        Buffer.from(message.physicalCard),
        decodeField('balance', () => writeUIntLE(message.balance, 4)),
      ])
    },
  },
)

export const pileBalanceResponseCodec = exactBodyCodec<PileBalanceResponse>(
  MessageType.PILE_BALANCE_RESPONSE,
  16,
  {
    decode: (body) => ({
      pileCode: bcd(body, 0, 7, 'pileCode'),
      physicalCard: Buffer.from(body.subarray(7, 15)),
      result: enumValue(body[15], [0, 1, 2], 'result'),
    }),
    encode: (message) => {
      if (
        !Buffer.isBuffer(message.physicalCard) ||
        message.physicalCard.length !== 8
      ) {
        invalidField('physicalCard')
      }
      assertEnum(message.result, [0, 1, 2], 'result')
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        Buffer.from(message.physicalCard),
        Buffer.from([message.result]),
      ])
    },
  },
)

export const workSettingCodec = exactBodyCodec<WorkSetting>(
  MessageType.WORK_SETTING,
  9,
  {
    decode: (body) => {
      const powerPercent = body[8]
      if (powerPercent < 30 || powerPercent > 100) {
        invalidField('powerPercent')
      }
      return {
        pileCode: bcd(body, 0, 7, 'pileCode'),
        permission: enumValue(body[7], [0, 1], 'permission'),
        powerPercent,
      }
    },
    encode: (message) => {
      assertEnum(message.permission, [0, 1], 'permission')
      assertUint8(message.powerPercent, 'powerPercent')
      if (message.powerPercent < 30 || message.powerPercent > 100) {
        invalidField('powerPercent')
      }
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        Buffer.from([message.permission, message.powerPercent]),
      ])
    },
  },
)

function resultCodec<T extends WorkResponse | BillingModelSettingResponse>(
  type: number,
): MessageCodec<T> {
  return exactBodyCodec<T>(type, 8, {
    decode: (body) =>
      ({
        pileCode: bcd(body, 0, 7, 'pileCode'),
        result: enumValue(body[7], [0, 1], 'result'),
      }) as T,
    encode: (message) => {
      assertEnum(message.result, [0, 1], 'result')
      return Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        Buffer.from([message.result]),
      ])
    },
  })
}

export const workResponseCodec = resultCodec<WorkResponse>(
  MessageType.WORK_RESPONSE,
)

function timeCodec<T extends TimeSetting | TimeResponse>(
  type: number,
): MessageCodec<T> {
  return exactBodyCodec<T>(type, 14, {
    decode: (body) =>
      ({
        pileCode: bcd(body, 0, 7, 'pileCode'),
        time: decodeField('time', () => decodeCp56Time2a(body.subarray(7, 14))),
      }) as T,
    encode: (message) =>
      Buffer.concat([
        encodedBcd(message.pileCode, 7, 'pileCode'),
        decodeField('time', () => encodeCp56Time2a(message.time)),
      ]),
  })
}

export const timeSettingCodec = timeCodec<TimeSetting>(MessageType.TIME_SETTING)
export const timeResponseCodec = timeCodec<TimeResponse>(
  MessageType.TIME_RESPONSE,
)

export const billingModelSettingCodec = exactBodyCodec<BillingModelSetting>(
  MessageType.BILLING_MODEL_SETTING,
  90,
  { decode: decodeBillingModelBody, encode: encodeBillingModelBody },
)

export const billingModelSettingResponseCodec =
  resultCodec<BillingModelSettingResponse>(
    MessageType.BILLING_MODEL_SETTING_RESPONSE,
  )
