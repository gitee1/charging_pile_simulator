import { Buffer } from 'node:buffer'

import {
  invalidField,
  MessageType,
  type MessageTypeValue,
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
  bmsChargingEndCodec,
  bmsDemandCodec,
  bmsErrorCodec,
  bmsHandshakeCodec,
  bmsInformationCodec,
  bmsParametersCodec,
  bmsStopCodec,
  chargerStopCodec,
  realtimeDataCodec,
  realtimeRequestCodec,
} from './realtime'
import {
  pileStartRequestCodec,
  platformStartResponseCodec,
  remoteStartRequestCodec,
  remoteStartResponseCodec,
  remoteStopRequestCodec,
  remoteStopResponseCodec,
  transactionConfirmationCodec,
  transactionRecordCodec,
} from './operations'
import {
  billingModelSettingCodec,
  billingModelSettingResponseCodec,
  pileBalanceResponseCodec,
  platformBalanceUpdateCodec,
  qrCodeResponseCodec,
  qrCodeSettingCodec,
  timeResponseCodec,
  timeSettingCodec,
  workResponseCodec,
  workSettingCodec,
} from './settings'

export * from '../message-types'
export * from './registration'
export * from './realtime'
export * from './operations'
export * from './settings'

type RegistryCodec = {
  readonly type: number
  decode(body: Buffer): unknown
}

export const codecMap = {
  [MessageType.LOGIN_REQUEST]: loginRequestCodec,
  [MessageType.LOGIN_RESPONSE]: loginResponseCodec,
  [MessageType.HEARTBEAT_REQUEST]: heartbeatRequestCodec,
  [MessageType.HEARTBEAT_RESPONSE]: heartbeatResponseCodec,
  [MessageType.BILLING_MODEL_VERIFY_REQUEST]: billingModelVerifyRequestCodec,
  [MessageType.BILLING_MODEL_VERIFY_RESPONSE]: billingModelVerifyResponseCodec,
  [MessageType.BILLING_MODEL_REQUEST]: billingModelRequestCodec,
  [MessageType.BILLING_MODEL_RESPONSE]: billingModelResponseCodec,
  [MessageType.REALTIME_REQUEST]: realtimeRequestCodec,
  [MessageType.REALTIME_DATA]: realtimeDataCodec,
  [MessageType.BMS_HANDSHAKE]: bmsHandshakeCodec,
  [MessageType.BMS_PARAMETERS]: bmsParametersCodec,
  [MessageType.BMS_CHARGING_END]: bmsChargingEndCodec,
  [MessageType.BMS_ERROR]: bmsErrorCodec,
  [MessageType.BMS_STOP]: bmsStopCodec,
  [MessageType.CHARGER_STOP]: chargerStopCodec,
  [MessageType.BMS_DEMAND]: bmsDemandCodec,
  [MessageType.BMS_INFORMATION]: bmsInformationCodec,
  [MessageType.PILE_START_REQUEST]: pileStartRequestCodec,
  [MessageType.PLATFORM_START_RESPONSE]: platformStartResponseCodec,
  [MessageType.REMOTE_START_RESPONSE]: remoteStartResponseCodec,
  [MessageType.REMOTE_START_REQUEST]: remoteStartRequestCodec,
  [MessageType.REMOTE_STOP_RESPONSE]: remoteStopResponseCodec,
  [MessageType.REMOTE_STOP_REQUEST]: remoteStopRequestCodec,
  [MessageType.TRANSACTION_RECORD]: transactionRecordCodec,
  [MessageType.TRANSACTION_CONFIRMATION]: transactionConfirmationCodec,
  [MessageType.PILE_BALANCE_RESPONSE]: pileBalanceResponseCodec,
  [MessageType.PLATFORM_BALANCE_UPDATE]: platformBalanceUpdateCodec,
  [MessageType.WORK_RESPONSE]: workResponseCodec,
  [MessageType.WORK_SETTING]: workSettingCodec,
  [MessageType.TIME_RESPONSE]: timeResponseCodec,
  [MessageType.TIME_SETTING]: timeSettingCodec,
  [MessageType.BILLING_MODEL_SETTING_RESPONSE]:
    billingModelSettingResponseCodec,
  [MessageType.BILLING_MODEL_SETTING]: billingModelSettingCodec,
  [MessageType.QR_CODE_SETTING]: qrCodeSettingCodec,
  [MessageType.QR_CODE_RESPONSE]: qrCodeResponseCodec,
} as const satisfies Record<MessageTypeValue, RegistryCodec>

export type KnownMessageType = keyof typeof codecMap

type DecodedFor<K extends KnownMessageType> = ReturnType<
  (typeof codecMap)[K]['decode']
>

export type KnownDecodedMessage = {
  [K in KnownMessageType]: {
    kind: 'known'
    type: K
    message: DecodedFor<K>
  }
}[KnownMessageType]

export type UnknownDecodedMessage = {
  kind: 'unknown'
  type: number
  body: Buffer
}

export type DecodedMessage = KnownDecodedMessage | UnknownDecodedMessage

function isKnownMessageType(type: number): type is KnownMessageType {
  return Object.hasOwn(codecMap, type)
}

export function decodeMessage(type: number, body: Buffer): DecodedMessage {
  if (!Number.isInteger(type) || type < 0 || type > 0xff) {
    invalidField('type', type)
  }
  if (!Buffer.isBuffer(body)) {
    invalidField('body', body)
  }
  if (!isKnownMessageType(type)) {
    return { kind: 'unknown', type, body: Buffer.from(body) }
  }

  const message = codecMap[type].decode(body)
  // The map lookup keeps type and decoded payload correlated; TypeScript loses that relation for unions.
  return { kind: 'known', type, message } as KnownDecodedMessage
}
