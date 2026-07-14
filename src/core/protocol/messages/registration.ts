import { Buffer } from 'node:buffer'

import { decodeAscii, encodeAscii } from '../bytes'
import {
  assertEnum,
  assertUint8,
  createGunCode,
  createGunCount,
  createModelCode,
  createPileCode,
  decodeField,
  MessageType,
  type BillingModelRequest,
  type BillingModelResponse,
  type BillingModelVerifyRequest,
  type BillingModelVerifyResponse,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type LoginRequest,
  type LoginResponse,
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

export const loginRequestCodec = exactBodyCodec<LoginRequest>(
  MessageType.LOGIN_REQUEST,
  30,
  {
    decode: (body) => ({
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      pileType: enumValue(body[7], [0, 1], 'pileType'),
      gunCount: createGunCount(body[8]),
      protocolVersion: body[9],
      programVersion: decodeField('programVersion', () =>
        decodeAscii(body.subarray(10, 18)),
      ),
      networkType: enumValue(body[18], [0, 1, 2, 3], 'networkType'),
      sim: decodeBcdField(body, 19, 10, 'sim', (value) => value),
      carrier: enumValue(body[29], [0, 2, 3, 4], 'carrier'),
    }),
    encode: (message) => {
      assertEnum(message.pileType, [0, 1], 'pileType')
      const gunCount = createGunCount(message.gunCount)
      assertUint8(message.protocolVersion, 'protocolVersion')
      assertEnum(message.networkType, [0, 1, 2, 3], 'networkType')
      assertEnum(message.carrier, [0, 2, 3, 4], 'carrier')
      return Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        Buffer.from([message.pileType, gunCount, message.protocolVersion]),
        decodeField('programVersion', () =>
          encodeAscii(message.programVersion, 8),
        ),
        Buffer.from([message.networkType]),
        encodeBcdField(message.sim, 10, 'sim'),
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
  },
)

export const heartbeatRequestCodec = exactBodyCodec<HeartbeatRequest>(
  MessageType.HEARTBEAT_REQUEST,
  9,
  {
    decode: (body) => ({
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      gunCode: decodeBcdField(body, 7, 1, 'gunCode', createGunCode),
      gunStatus: enumValue(body[8], [0, 1], 'gunStatus'),
    }),
    encode: (message) => {
      assertEnum(message.gunStatus, [0, 1], 'gunStatus')
      return Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        encodeBcdField(createGunCode(message.gunCode), 1, 'gunCode'),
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
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      gunCode: decodeBcdField(body, 7, 1, 'gunCode', createGunCode),
      response: enumValue(body[8], [0], 'response'),
    }),
    encode: (message) => {
      assertEnum(message.response, [0], 'response')
      return Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        encodeBcdField(createGunCode(message.gunCode), 1, 'gunCode'),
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
        pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
        modelCode: decodeBcdField(body, 7, 2, 'modelCode', createModelCode),
      }),
      encode: (message) =>
        Buffer.concat([
          encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
          encodeBcdField(createModelCode(message.modelCode), 2, 'modelCode'),
        ]),
    },
  )

export const billingModelVerifyResponseCodec =
  exactBodyCodec<BillingModelVerifyResponse>(
    MessageType.BILLING_MODEL_VERIFY_RESPONSE,
    10,
    {
      decode: (body) => ({
        pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
        modelCode: decodeBcdField(body, 7, 2, 'modelCode', createModelCode),
        result: enumValue(body[9], [0, 1], 'result'),
      }),
      encode: (message) => {
        assertEnum(message.result, [0, 1], 'result')
        return Buffer.concat([
          encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
          encodeBcdField(createModelCode(message.modelCode), 2, 'modelCode'),
          Buffer.from([message.result]),
        ])
      },
    },
  )

export const billingModelRequestCodec = exactBodyCodec<BillingModelRequest>(
  MessageType.BILLING_MODEL_REQUEST,
  7,
  {
    decode: (body) => ({
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
    }),
    encode: (message) =>
      encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
  },
)

export const billingModelResponseCodec = exactBodyCodec<BillingModelResponse>(
  MessageType.BILLING_MODEL_RESPONSE,
  MODEL_BODY_LENGTH,
  { decode: decodeBillingModelBody, encode: encodeBillingModelBody },
)
