import { Buffer } from 'node:buffer'

import { encodeFrame, type DecodedFrame } from '../frame'
import {
  decodeAscii,
  decodeBcd,
  decodeCp56Time2a,
  encodeAscii,
  encodeCp56Time2a,
  readUIntLE,
  writeUIntLE,
} from '../bytes'
import {
  assertEnum,
  createGunCode,
  createLogicalCard,
  createPileCode,
  decodeField,
  invalidField,
  MessageType,
  type PileStartRequest,
  type PlatformStartResponse,
  type RealtimeRequest,
  type RemoteStartRequest,
  type RemoteStartResponse,
  type RemoteStopResponse,
  type StopReason,
  type TransactionConfirmation,
  type TransactionMessage,
  type TransactionRecord,
  type TransactionTariffBucket,
} from '../message-types'
import {
  decodeBcdField,
  encodeBcdField,
  enumValue,
  exactBodyCodec,
} from './codec-helpers'

function fixedBuffer(value: Buffer, bytes: number, field: string): Buffer {
  if (!Buffer.isBuffer(value) || value.length !== bytes) {
    invalidField(field, value)
  }
  return Buffer.from(value)
}

function transactionId(value: Buffer): Buffer {
  const owned = fixedBuffer(value, 16, 'transactionId')
  try {
    decodeBcd(owned)
  } catch (error) {
    invalidField('transactionId', Buffer.from(owned), error)
  }
  return owned
}

function physicalCard(value: Buffer): Buffer {
  return fixedBuffer(value, 8, 'physicalCard')
}

function encodeVin(value: string): Buffer {
  if (value === '') return Buffer.alloc(17)
  if (typeof value !== 'string' || value.length !== 17) {
    invalidField('vin', value)
  }
  const encoded = decodeField('vin', () => encodeAscii(value, 17))
  if (encoded.includes(0)) invalidField('vin', value)
  return encoded
}

function decodeVin(body: Buffer, offset: number): string {
  const encoded = body.subarray(offset, offset + 17)
  if (encoded.every((byte) => byte === 0)) return ''
  if (encoded.includes(0)) invalidField('vin', Buffer.from(encoded))
  try {
    return decodeAscii(encoded)
  } catch (error) {
    invalidField('vin', Buffer.from(encoded), error)
  }
}

function decodeLogicalCard(
  body: Buffer,
  offset: number,
): ReturnType<typeof createLogicalCard> {
  const encoded = Buffer.from(body.subarray(offset, offset + 8))
  try {
    return createLogicalCard(decodeBcd(encoded))
  } catch (error) {
    invalidField('logicalCard', encoded, error)
  }
}

function bigintBytes(value: bigint, bytes: number, field: string): Buffer {
  if (typeof value !== 'bigint') invalidField(field, value)
  try {
    return writeUIntLE(value, bytes)
  } catch (error) {
    invalidField(field, value, error)
  }
}

function decodeTime(body: Buffer, offset: number, field: string): Date {
  const encoded = Buffer.from(body.subarray(offset, offset + 7))
  try {
    return decodeCp56Time2a(encoded)
  } catch (error) {
    invalidField(field, encoded, error)
  }
}

function decodeTransactionHeader(body: Buffer): TransactionMessage {
  return {
    transactionId: transactionId(body.subarray(0, 16)),
    pileCode: decodeBcdField(body, 16, 7, 'pileCode', createPileCode),
    gunCode: decodeBcdField(body, 23, 1, 'gunCode', createGunCode),
  }
}

function encodeTransactionHeader(message: TransactionMessage): Buffer {
  return Buffer.concat([
    transactionId(message.transactionId),
    encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
    encodeBcdField(createGunCode(message.gunCode), 1, 'gunCode'),
  ])
}

function decodePileGun(body: Buffer): RealtimeRequest {
  return {
    pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
    gunCode: decodeBcdField(body, 7, 1, 'gunCode', createGunCode),
  }
}

function encodePileGun(message: RealtimeRequest): Buffer {
  return Buffer.concat([
    encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
    encodeBcdField(createGunCode(message.gunCode), 1, 'gunCode'),
  ])
}

export const pileStartRequestCodec = exactBodyCodec<PileStartRequest>(
  MessageType.PILE_START_REQUEST,
  51,
  {
    decode: (body) => {
      return {
        ...decodePileGun(body),
        startMethod: enumValue(body[8], [1, 2, 3], 'startMethod'),
        passwordRequired: enumValue(body[9], [0, 1], 'passwordRequired'),
        physicalCard: physicalCard(body.subarray(10, 18)),
        passwordMd5: fixedBuffer(body.subarray(18, 34), 16, 'passwordMd5'),
        vin: decodeVin(body, 34),
      }
    },
    encode: (message) => {
      assertEnum(message.startMethod, [1, 2, 3], 'startMethod')
      assertEnum(message.passwordRequired, [0, 1], 'passwordRequired')
      return Buffer.concat([
        encodePileGun(message),
        Buffer.from([message.startMethod, message.passwordRequired]),
        physicalCard(message.physicalCard),
        fixedBuffer(message.passwordMd5, 16, 'passwordMd5'),
        encodeVin(message.vin),
      ])
    },
  },
)

export const platformStartResponseCodec = exactBodyCodec<PlatformStartResponse>(
  MessageType.PLATFORM_START_RESPONSE,
  38,
  {
    decode: (body) => {
      const result = enumValue(body[36], [0, 1], 'result')
      const failureReason = enumValue(
        body[37],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        'failureReason',
      )
      if (result === 0 && failureReason === 0) invalidField('failureReason', failureReason)
      return {
        ...decodeTransactionHeader(body),
        logicalCard: decodeLogicalCard(body, 24),
        balance: readUIntLE(body, 32, 4),
        result,
        failureReason,
      }
    },
    encode: (message) => {
      assertEnum(message.result, [0, 1], 'result')
      assertEnum(
        message.failureReason,
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        'failureReason',
      )
      if (message.result === 0 && message.failureReason === 0) invalidField('failureReason', message.failureReason)
      return Buffer.concat([
        encodeTransactionHeader(message),
        encodeBcdField(
          createLogicalCard(message.logicalCard),
          8,
          'logicalCard',
        ),
        bigintBytes(message.balance, 4, 'balance'),
        Buffer.from([message.result, message.failureReason]),
      ])
    },
  },
)

export const remoteStartRequestCodec = exactBodyCodec<RemoteStartRequest>(
  MessageType.REMOTE_START_REQUEST,
  44,
  {
    decode: (body) => ({
      ...decodeTransactionHeader(body),
      logicalCard: decodeLogicalCard(body, 24),
      physicalCard: physicalCard(body.subarray(32, 40)),
      balance: readUIntLE(body, 40, 4),
    }),
    encode: (message) =>
      Buffer.concat([
        encodeTransactionHeader(message),
        encodeBcdField(
          createLogicalCard(message.logicalCard),
          8,
          'logicalCard',
        ),
        physicalCard(message.physicalCard),
        bigintBytes(message.balance, 4, 'balance'),
      ]),
  },
)

export const remoteStartResponseCodec = exactBodyCodec<RemoteStartResponse>(
  MessageType.REMOTE_START_RESPONSE,
  26,
  {
    decode: (body) => ({
      ...decodeTransactionHeader(body),
      result: enumValue(body[24], [0, 1], 'result'),
      failureReason: enumValue(body[25], [0, 1, 2, 3, 4, 5], 'failureReason'),
    }),
    encode: (message) => {
      assertEnum(message.result, [0, 1], 'result')
      assertEnum(message.failureReason, [0, 1, 2, 3, 4, 5], 'failureReason')
      return Buffer.concat([
        encodeTransactionHeader(message),
        Buffer.from([message.result, message.failureReason]),
      ])
    },
  },
)

export const remoteStopRequestCodec = exactBodyCodec<RealtimeRequest>(
  MessageType.REMOTE_STOP_REQUEST,
  8,
  { decode: decodePileGun, encode: encodePileGun },
)

export const remoteStopResponseCodec = exactBodyCodec<RemoteStopResponse>(
  MessageType.REMOTE_STOP_RESPONSE,
  10,
  {
    decode: (body) => ({
      ...decodePileGun(body),
      result: enumValue(body[8], [0, 1], 'result'),
      failureReason: enumValue(body[9], [0, 1, 2, 3], 'failureReason'),
    }),
    encode: (message) => {
      assertEnum(message.result, [0, 1], 'result')
      assertEnum(message.failureReason, [0, 1, 2, 3], 'failureReason')
      return Buffer.concat([
        encodePileGun(message),
        Buffer.from([message.result, message.failureReason]),
      ])
    },
  },
)

export function encodeOperationResponseFrame(
  request: DecodedFrame,
  response: RemoteStartResponse | RemoteStopResponse,
): Buffer {
  if (request.encryption !== 0) {
    invalidField('request.encryption', request.encryption)
  }
  if (typeof response !== 'object' || response === null) {
    invalidField('response', response)
  }

  if (request.type === MessageType.REMOTE_START_REQUEST) {
    remoteStartRequestCodec.decode(request.body)
    if (!('transactionId' in response)) invalidField('response', response)
    return encodeFrame({
      sequence: request.sequence,
      encryption: 0,
      type: MessageType.REMOTE_START_RESPONSE,
      body: remoteStartResponseCodec.encode(response),
    })
  }

  if (request.type === MessageType.REMOTE_STOP_REQUEST) {
    remoteStopRequestCodec.decode(request.body)
    if ('transactionId' in response) invalidField('response', response)
    return encodeFrame({
      sequence: request.sequence,
      encryption: 0,
      type: MessageType.REMOTE_STOP_RESPONSE,
      body: remoteStopResponseCodec.encode(response),
    })
  }

  invalidField('request.type', request.type)
}

const TARIFF_NAMES = ['sharp', 'peak', 'flat', 'valley'] as const
const TARIFF_FIELDS = [
  'priceHundredThousandths',
  'energyTenThousandths',
  'lossEnergyTenThousandths',
  'amountTenThousandths',
] as const

function decodeTariff(body: Buffer, offset: number): TransactionTariffBucket {
  return {
    priceHundredThousandths: readUIntLE(body, offset, 4),
    energyTenThousandths: readUIntLE(body, offset + 4, 4),
    lossEnergyTenThousandths: readUIntLE(body, offset + 8, 4),
    amountTenThousandths: readUIntLE(body, offset + 12, 4),
  }
}

function encodeTariff(
  bucket: TransactionTariffBucket,
  name: (typeof TARIFF_NAMES)[number],
): Buffer {
  if (typeof bucket !== 'object' || bucket === null) invalidField(name, bucket)
  return Buffer.concat(
    TARIFF_FIELDS.map((field) =>
      bigintBytes(bucket[field], 4, `${name}.${field}`),
    ),
  )
}

function isStopReason(value: number): boolean {
  return (
    value === 0 || (Number.isInteger(value) && value >= 0x40 && value <= 0x90)
  )
}

function stopReason(value: number): StopReason {
  if (!isStopReason(value)) invalidField('stopReason', value)
  return value as StopReason
}

export const transactionRecordCodec = exactBodyCodec<TransactionRecord>(
  MessageType.TRANSACTION_RECORD,
  158,
  {
    decode: (body) => ({
      ...decodeTransactionHeader(body),
      startTime: decodeTime(body, 24, 'startTime'),
      endTime: decodeTime(body, 31, 'endTime'),
      sharp: decodeTariff(body, 38),
      peak: decodeTariff(body, 54),
      flat: decodeTariff(body, 70),
      valley: decodeTariff(body, 86),
      meterStartTenThousandths: readUIntLE(body, 102, 5),
      meterEndTenThousandths: readUIntLE(body, 107, 5),
      totalEnergyTenThousandths: readUIntLE(body, 112, 4),
      totalLossEnergyTenThousandths: readUIntLE(body, 116, 4),
      totalAmountTenThousandths: readUIntLE(body, 120, 4),
      vin: decodeVin(body, 124),
      transactionType: enumValue(body[141], [1, 2, 4, 5], 'transactionType'),
      transactionTime: decodeTime(body, 142, 'transactionTime'),
      stopReason: stopReason(body[149]),
      physicalCard: physicalCard(body.subarray(150, 158)),
    }),
    encode: (message) => {
      assertEnum(message.transactionType, [1, 2, 4, 5], 'transactionType')
      return Buffer.concat([
        encodeTransactionHeader(message),
        decodeField('startTime', () => encodeCp56Time2a(message.startTime)),
        decodeField('endTime', () => encodeCp56Time2a(message.endTime)),
        ...TARIFF_NAMES.map((name) => encodeTariff(message[name], name)),
        bigintBytes(
          message.meterStartTenThousandths,
          5,
          'meterStartTenThousandths',
        ),
        bigintBytes(
          message.meterEndTenThousandths,
          5,
          'meterEndTenThousandths',
        ),
        bigintBytes(
          message.totalEnergyTenThousandths,
          4,
          'totalEnergyTenThousandths',
        ),
        bigintBytes(
          message.totalLossEnergyTenThousandths,
          4,
          'totalLossEnergyTenThousandths',
        ),
        bigintBytes(
          message.totalAmountTenThousandths,
          4,
          'totalAmountTenThousandths',
        ),
        encodeVin(message.vin),
        Buffer.from([message.transactionType]),
        decodeField('transactionTime', () =>
          encodeCp56Time2a(message.transactionTime),
        ),
        Buffer.from([stopReason(message.stopReason)]),
        physicalCard(message.physicalCard),
      ])
    },
  },
)

export const transactionConfirmationCodec =
  exactBodyCodec<TransactionConfirmation>(
    MessageType.TRANSACTION_CONFIRMATION,
    17,
    {
      decode: (body) => ({
        transactionId: transactionId(body.subarray(0, 16)),
        result: enumValue(body[16], [0, 1], 'result'),
      }),
      encode: (message) => {
        assertEnum(message.result, [0, 1], 'result')
        return Buffer.concat([
          transactionId(message.transactionId),
          Buffer.from([message.result]),
        ])
      },
    },
  )
