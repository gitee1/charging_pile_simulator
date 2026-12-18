import { Buffer } from 'node:buffer'
import { MAX_FRAME_BODY_LENGTH } from '../frame'

import {
  decodeCp56Time2a,
  encodeCp56Time2a,
  readUIntLE,
  writeUIntLE,
} from '../bytes'
import {
  assertBodyLength,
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
  type QrCodeResponse,
  type QrCodeSetting,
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

// F0: pile BCD (7), QR type (1), prefix byte length (1), then the exact prefix bytes.
const QR_CODE_SETTING_HEADER = 9
const MAX_QR_PREFIX_BYTES = MAX_FRAME_BODY_LENGTH - QR_CODE_SETTING_HEADER
const qrTextDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function validateQrPrefix(prefix: string, byteLength: number): void {
  if (byteLength < 1 || byteLength > MAX_QR_PREFIX_BYTES || /\s/u.test(prefix) ||
    [...prefix].some((character) => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f)) {
    invalidField('prefix', prefix)
  }
}

export const qrCodeSettingCodec: MessageCodec<QrCodeSetting> = {
  type: MessageType.QR_CODE_SETTING,
  decode(body) {
    if (body.length < QR_CODE_SETTING_HEADER) assertBodyLength(body, QR_CODE_SETTING_HEADER)
    const byteLength = body[8]
    assertBodyLength(body, QR_CODE_SETTING_HEADER + byteLength)
    const prefix = decodeField('prefix', () => qrTextDecoder.decode(body.subarray(QR_CODE_SETTING_HEADER)))
    validateQrPrefix(prefix, byteLength)
    return {
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      qrType: enumValue(body[7], [0, 1] as const, 'qrType'),
      prefix,
    }
  },
  encode(message) {
    assertEnum(message.qrType, [0, 1], 'qrType')
    const bytes = Buffer.from(message.prefix, 'utf8')
    validateQrPrefix(message.prefix, bytes.length)
    return Buffer.concat([
      encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
      Buffer.from([message.qrType, bytes.length]),
      bytes,
    ])
  },
}

export const qrCodeResponseCodec: MessageCodec<QrCodeResponse> = resultCodec(MessageType.QR_CODE_RESPONSE)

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
