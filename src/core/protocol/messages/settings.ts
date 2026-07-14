import { Buffer } from 'node:buffer'

import {
  decodeCp56Time2a,
  encodeCp56Time2a,
  readUIntLE,
  writeUIntLE,
} from '../bytes'
import {
  assertEnum,
  assertUint8,
  createGunCode,
  createPileCode,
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
import {
  decodeBcdField,
  encodeBcdField,
  enumValue,
  exactBodyCodec,
} from './codec-helpers'
import {
  decodeBillingModelBody,
  encodeBillingModelBody,
  MODEL_BODY_LENGTH,
} from './model-body'

export const platformBalanceUpdateCodec = exactBodyCodec<PlatformBalanceUpdate>(
  MessageType.PLATFORM_BALANCE_UPDATE,
  20,
  {
    decode: (body) => ({
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      gunCode: decodeBcdField(body, 7, 1, 'gunCode', createGunCode),
      physicalCard: Buffer.from(body.subarray(8, 16)),
      balance: readUIntLE(body, 16, 4),
    }),
    encode: (message) => {
      if (
        !Buffer.isBuffer(message.physicalCard) ||
        message.physicalCard.length !== 8
      ) {
        invalidField('physicalCard', message.physicalCard)
      }
      return Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        encodeBcdField(createGunCode(message.gunCode), 1, 'gunCode'),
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
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      physicalCard: Buffer.from(body.subarray(7, 15)),
      result: enumValue(body[15], [0, 1, 2], 'result'),
    }),
    encode: (message) => {
      if (
        !Buffer.isBuffer(message.physicalCard) ||
        message.physicalCard.length !== 8
      ) {
        invalidField('physicalCard', message.physicalCard)
      }
      assertEnum(message.result, [0, 1, 2], 'result')
      return Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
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
        invalidField('powerPercent', powerPercent)
      }
      return {
        pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
        permission: enumValue(body[7], [0, 1], 'permission'),
        powerPercent,
      }
    },
    encode: (message) => {
      assertEnum(message.permission, [0, 1], 'permission')
      assertUint8(message.powerPercent, 'powerPercent')
      if (message.powerPercent < 30 || message.powerPercent > 100) {
        invalidField('powerPercent', message.powerPercent)
      }
      return Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        Buffer.from([message.permission, message.powerPercent]),
      ])
    },
  },
)

function resultCodec(type: number): MessageCodec<WorkResponse> {
  return exactBodyCodec<WorkResponse>(type, 8, {
    decode: (body) => ({
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      result: enumValue(body[7], [0, 1], 'result'),
    }),
    encode: (message) => {
      assertEnum(message.result, [0, 1], 'result')
      return Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        Buffer.from([message.result]),
      ])
    },
  })
}

export const workResponseCodec = resultCodec(MessageType.WORK_RESPONSE)

function timeCodec(type: number): MessageCodec<TimeSetting> {
  return exactBodyCodec<TimeSetting>(type, 14, {
    decode: (body) => ({
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      time: decodeField('time', () => decodeCp56Time2a(body.subarray(7, 14))),
    }),
    encode: (message) =>
      Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        decodeField('time', () => encodeCp56Time2a(message.time)),
      ]),
  })
}

export const timeSettingCodec = timeCodec(MessageType.TIME_SETTING)
export const timeResponseCodec: MessageCodec<TimeResponse> = timeCodec(
  MessageType.TIME_RESPONSE,
)

export const billingModelSettingCodec = exactBodyCodec<BillingModelSetting>(
  MessageType.BILLING_MODEL_SETTING,
  MODEL_BODY_LENGTH,
  { decode: decodeBillingModelBody, encode: encodeBillingModelBody },
)

export const billingModelSettingResponseCodec: MessageCodec<BillingModelSettingResponse> =
  resultCodec(MessageType.BILLING_MODEL_SETTING_RESPONSE)
