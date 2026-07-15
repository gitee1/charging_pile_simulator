import type { StopReason } from '../protocol/messages'

export type StartupFailure =
  | 'unplugged'
  | 'offline'
  | 'device-fault'
  | 'module-fault'
  | 'emergency-stop'
  | 'no-billing-model'
  | 'already-charging'
  | 'bms-not-ready'
  | 'temperature'
  | 'battery-reversed'
  | 'electronic-lock'
  | 'contactor'
  | 'insulation'
  | 'bms-handshake-timeout'
  | 'bms-identification-timeout'
  | 'bms-parameters-timeout'
  | 'bms-ready-timeout'
  | 'bms-status-timeout'
  | 'bms-demand-timeout'
  | 'bms-information-timeout'
  | 'other'

export type RemoteStartFailure = Extract<
  StartupFailure,
  | 'unplugged'
  | 'offline'
  | 'device-fault'
  | 'no-billing-model'
  | 'already-charging'
>

// 云快充平台协议 V1.6 13.1，PDF 物理页 42-44。
export const STARTUP_STOP_REASON = {
  unplugged: 0x4b,
  offline: 0x65,
  'device-fault': 0x4a,
  'module-fault': 0x4f,
  'emergency-stop': 0x50,
  'no-billing-model': 0x65,
  'already-charging': 0x65,
  'bms-not-ready': 0x52,
  temperature: 0x53,
  'battery-reversed': 0x54,
  'electronic-lock': 0x55,
  contactor: 0x56,
  insulation: 0x57,
  'bms-handshake-timeout': 0x59,
  'bms-identification-timeout': 0x5a,
  'bms-parameters-timeout': 0x5b,
  'bms-ready-timeout': 0x5c,
  'bms-status-timeout': 0x5d,
  'bms-demand-timeout': 0x5e,
  'bms-information-timeout': 0x5f,
  other: 0x65,
} as const satisfies Readonly<Record<StartupFailure, StopReason>>

const REMOTE_FAILURE_REASONS: Readonly<
  Record<RemoteStartFailure, 1 | 2 | 3 | 4 | 5>
> = {
  offline: 4,
  'device-fault': 3,
  'no-billing-model': 3,
  'already-charging': 2,
  unplugged: 5,
}

export function mapStartupFailureToStopReason(
  failure: StartupFailure,
): StopReason {
  return STARTUP_STOP_REASON[failure]
}

export function remoteStartFailure(failure: RemoteStartFailure): {
  failureReason: 1 | 2 | 3 | 4 | 5
  canWaitForPlug: boolean
  stopReason: StopReason
} {
  return {
    failureReason: REMOTE_FAILURE_REASONS[failure],
    canWaitForPlug: failure === 'unplugged',
    stopReason: mapStartupFailureToStopReason(failure),
  }
}
