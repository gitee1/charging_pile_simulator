import { Buffer } from 'node:buffer'

import {
  invalidField,
  MessageType,
  type DecodedMessage,
} from '../message-types'
import {
  billingModelRequestCodec,
  billingModelResponseCodec,
  billingModelVerifyRequestCodec,
  billingModelVerifyResponseCodec,
  heartbeatRequestCodec,
  heartbeatResponseCodec,
  loginRequestCodec,
  loginResponseCodec,
} from './registration'
import {
  billingModelSettingCodec,
  billingModelSettingResponseCodec,
  pileBalanceResponseCodec,
  platformBalanceUpdateCodec,
  timeResponseCodec,
  timeSettingCodec,
  workResponseCodec,
  workSettingCodec,
} from './settings'

export * from '../message-types'
export * from './registration'
export * from './settings'

export function decodeMessage(type: number, body: Buffer): DecodedMessage {
  if (
    !Number.isInteger(type) ||
    type < 0 ||
    type > 0xff ||
    !Buffer.isBuffer(body)
  ) {
    invalidField('type or body')
  }

  switch (type) {
    case MessageType.LOGIN_REQUEST:
      return { kind: 'known', type, message: loginRequestCodec.decode(body) }
    case MessageType.LOGIN_RESPONSE:
      return { kind: 'known', type, message: loginResponseCodec.decode(body) }
    case MessageType.HEARTBEAT_REQUEST:
      return {
        kind: 'known',
        type,
        message: heartbeatRequestCodec.decode(body),
      }
    case MessageType.HEARTBEAT_RESPONSE:
      return {
        kind: 'known',
        type,
        message: heartbeatResponseCodec.decode(body),
      }
    case MessageType.BILLING_MODEL_VERIFY_REQUEST:
      return {
        kind: 'known',
        type,
        message: billingModelVerifyRequestCodec.decode(body),
      }
    case MessageType.BILLING_MODEL_VERIFY_RESPONSE:
      return {
        kind: 'known',
        type,
        message: billingModelVerifyResponseCodec.decode(body),
      }
    case MessageType.BILLING_MODEL_REQUEST:
      return {
        kind: 'known',
        type,
        message: billingModelRequestCodec.decode(body),
      }
    case MessageType.BILLING_MODEL_RESPONSE:
      return {
        kind: 'known',
        type,
        message: billingModelResponseCodec.decode(body),
      }
    case MessageType.PILE_BALANCE_RESPONSE:
      return {
        kind: 'known',
        type,
        message: pileBalanceResponseCodec.decode(body),
      }
    case MessageType.PLATFORM_BALANCE_UPDATE:
      return {
        kind: 'known',
        type,
        message: platformBalanceUpdateCodec.decode(body),
      }
    case MessageType.WORK_RESPONSE:
      return { kind: 'known', type, message: workResponseCodec.decode(body) }
    case MessageType.WORK_SETTING:
      return { kind: 'known', type, message: workSettingCodec.decode(body) }
    case MessageType.TIME_RESPONSE:
      return { kind: 'known', type, message: timeResponseCodec.decode(body) }
    case MessageType.TIME_SETTING:
      return { kind: 'known', type, message: timeSettingCodec.decode(body) }
    case MessageType.BILLING_MODEL_SETTING_RESPONSE:
      return {
        kind: 'known',
        type,
        message: billingModelSettingResponseCodec.decode(body),
      }
    case MessageType.BILLING_MODEL_SETTING:
      return {
        kind: 'known',
        type,
        message: billingModelSettingCodec.decode(body),
      }
    default:
      return { kind: 'unknown', type, body: Buffer.from(body) }
  }
}
