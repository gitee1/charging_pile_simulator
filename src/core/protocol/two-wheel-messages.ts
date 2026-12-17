import { Buffer } from 'node:buffer'

import { decodeAscii, decodeBcd, encodeAscii, encodeBcd } from './bytes'
import { invalidField, MessageValidationError } from './message-types'

export const TwoWheelCommand = {
  LOGIN_REQUEST: 0xa0,
  LOGIN_RESPONSE: 0xa1,
  REMOTE_CONTROL: 0xa2,
  REMOTE_CONTROL_RESPONSE: 0xa3,
  HEARTBEAT: 0xa4,
  HEARTBEAT_RESPONSE: 0xa5,
  HEARTBEAT_INTERVAL: 0xa6,
  HEARTBEAT_INTERVAL_RESPONSE: 0xa7,
  TIME_REQUEST: 0xa8,
  TIME_RESPONSE: 0xa9,
  ALL_PORT_STATUS_REQUEST: 0xb0,
  ALL_PORT_STATUS: 0xb1,
  PORT_STATUS_REQUEST: 0xb2,
  PORT_STATUS: 0xb3,
  LOCAL_START: 0xb4,
  LOCAL_START_RESPONSE: 0xb5,
  CARD_START: 0xb6,
  CARD_START_FAILURE: 0xbd,
  REMOTE_START: 0xb7,
  REMOTE_START_RESPONSE: 0xb8,
  REMOTE_STOP: 0xb9,
  REMOTE_STOP_RESPONSE: 0xba,
  SETTLEMENT: 0xbb,
  SETTLEMENT_RESPONSE: 0xbc,
  FAULT: 0xc0,
  FAULT_RESPONSE: 0xc1,
  STAGE_REPORT: 0xc2,
  SET_PARAMETERS: 0xc3,
  SET_PARAMETERS_RESPONSE: 0xc4,
  READ_PARAMETERS: 0xc5,
  READ_PARAMETERS_RESPONSE: 0xc6,
  PLATFORM_PARAMETERS: 0xc7,
  CARD_BALANCE: 0xd0,
  CARD_BALANCE_RESPONSE: 0xd1,
} as const

export type TwoWheelCommandValue = typeof TwoWheelCommand[keyof typeof TwoWheelCommand]

export interface TwoWheelMessageCodec<T> {
  readonly command: number
  decode(data: Buffer): T
  encode(message: T): Buffer
}

export type TwoWheelBcdTime = string

export interface TwoWheelLogin {
  readonly mainboardId: string
  readonly hardwareVersion: string
  readonly softwareId: string
  readonly softwareVersion: number
  readonly moduleId: string
  readonly simNumber: string
  readonly signal: number
}
export interface TwoWheelLoginResponse { readonly result: 0 | 1; readonly time: TwoWheelBcdTime }
export interface TwoWheelRemoteControl { readonly controlType: 1 | 2 | 3; readonly upgradeIdSelected: 0 | 1; readonly upgradeId: string }
export interface TwoWheelRemoteControlResponse { readonly controlType: 1 | 2 | 3; readonly result: 0 }
export interface TwoWheelHeartbeat { readonly mainboardId: string; readonly moduleId: string; readonly signal: number }
export interface TwoWheelResult { readonly result: number }
export interface TwoWheelInterval { readonly intervalSeconds: number }
export interface TwoWheelTimeMessage { readonly time: TwoWheelBcdTime }

export type TwoWheelPortState = 0 | 1 | 3 | 4 | 0xff
export interface TwoWheelPortTelemetry {
  readonly portNo: number
  readonly remainingMinutes: number
  readonly remainingSeconds: number
  readonly elapsedMinutes: number
  readonly elapsedSeconds: number
  readonly remainingEnergy: number
  readonly chargedEnergy: number
  readonly instantaneousPower: number
}
export interface TwoWheelAllPortStatus {
  readonly overallStatus: number
  readonly inputVoltage: number
  readonly temperature: number
  readonly portCount: number
  readonly portStates: readonly TwoWheelPortState[]
  readonly chargingPortCount: number
  readonly ports: readonly TwoWheelPortTelemetry[]
}
export interface TwoWheelPortRequest { readonly portNo: number }
export interface TwoWheelPortStatus {
  readonly portNo: number
  readonly status: TwoWheelPortState
  readonly orderNo: string
  readonly startTime: TwoWheelBcdTime
  readonly remainingMinutes: number
  readonly remainingSeconds: number
  readonly chargeType: 0 | 1 | 4
  readonly elapsedMinutes: number
  readonly elapsedSeconds: number
  readonly consumptionType: number
  readonly remainingEnergy: number
  readonly chargedEnergy: number
  readonly instantaneousPower: number
  readonly gear: 0 | 1 | 2 | 3 | 4
  readonly amount: number
  readonly cardNo: number
}
export interface TwoWheelLocalStart extends Omit<TwoWheelPortStatus, 'chargeType' | 'consumptionType' | 'gear'> {
  readonly chargeType: 0 | 1 | 4
  readonly consumptionType: 0 | 1 | 4
  readonly gear: 1 | 2 | 3 | 4 | 5
}
export interface TwoWheelCardStart {
  readonly portNo: number
  readonly cardNo: number
  readonly amount: number
  readonly reserved: number
}
export interface TwoWheelCardStartFailure { readonly reason: 0 | 1; readonly cardNo: number; readonly balance: number; readonly reserved: number }
export interface TwoWheelRemoteStart {
  readonly portNo: number
  readonly orderNo: string
  readonly chargeType: 0 | 1 | 2 | 3 | 4
  readonly consumptionType: 2 | 3
  readonly durationOrEnergy: number
  readonly cardNo: number
  readonly cardBalance: number
}
export interface TwoWheelRemoteStartResponse { readonly controlType: 0 | 1 | 2 | 3; readonly portNo: number }
export interface TwoWheelRemoteStop { readonly portNo: number }
export interface TwoWheelRemoteStopResponse { readonly controlType: 0 | 1 | 4 | 10; readonly portNo: number }
export interface TwoWheelSettlement {
  readonly uploadFlag: number
  readonly portNo: number
  readonly orderNo: string
  readonly startTime: TwoWheelBcdTime
  readonly endTime: TwoWheelBcdTime
  readonly remainingMinutes: number
  readonly remainingSeconds: number
  readonly chargeType: number
  readonly elapsedMinutes: number
  readonly elapsedSeconds: number
  readonly consumptionType: number
  readonly remainingEnergy: number
  readonly chargedEnergy: number
  readonly amount: number
  readonly cardNo: number
  readonly stopReason: number
  readonly gear: number
  readonly endPower: number
}
export interface TwoWheelSettlementResponse { readonly result: 0; readonly portNo: number }
export interface TwoWheelFault { readonly portNo: number; readonly faultType: number; readonly temperature: number; readonly voltage: number }
export interface TwoWheelFaultResponse { readonly result: 0; readonly portNo: number }
export interface TwoWheelStageReport {
  readonly portNo: number
  readonly currentStageMinutes: number
  readonly currentGear: number
  readonly nextStageMinutes: number
  readonly nextGear: number
  readonly stagePower: number
}
export interface TwoWheelParameters {
  readonly mode: number
  readonly volume: number
  readonly localCoinMinutes: number
  readonly localCardMinutes: number
  readonly cardFee: number
  readonly cardRefund: number
  readonly gearPower: readonly number[]
  readonly stageRatio: readonly number[]
  readonly fullStop: number
  readonly floatPower: number
  readonly floatSeconds: number
  readonly deductionSeconds: number
  readonly password: number
  readonly temperatureProtection: number
  readonly extendedGearPower: readonly number[]
  readonly extendedStageRatio: readonly number[]
}
export interface TwoWheelParameterControl { readonly controlType: number }
export interface TwoWheelCardBalanceRequest { readonly controlType: 0; readonly cardNo: number }
export interface TwoWheelCardBalanceResponse { readonly controlType: 0 | 1; readonly cardNo: number; readonly balance: number }

const CHARGE_TYPES = [0, 1, 4] as const
const ALL_CONSUMPTION_TYPES = [0, 1, 2, 3, 4] as const
const B4_GEARS = [1, 2, 3, 4, 5] as const
const STOP_REASONS = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10] as const

export const TWO_WHEEL_COMMAND_NAMES: Readonly<Record<number, string>> = Object.freeze(Object.fromEntries(
  Object.entries(TwoWheelCommand).map(([name, command]) => [command, name]),
))

const portStateValues = [0, 1, 3, 4, 0xff] as const
const activePortStateValues = [0, 1, 3, 4] as const
const codec = <T>(command: number, length: number | ((data: Buffer) => boolean), operations: { decode(data: Buffer): T; encode(message: T): Buffer }): TwoWheelMessageCodec<T> => ({
  command,
  decode(data) {
    if (!Buffer.isBuffer(data) || (typeof length === 'number' ? data.length !== length : !length(data))) invalidField(`0x${command.toString(16).toUpperCase()}.data`, data)
    return operations.decode(data)
  },
  encode(message) {
    const data = operations.encode(message)
    if (typeof length === 'number' ? data.length !== length : !length(data)) invalidField(`0x${command.toString(16).toUpperCase()}.data`, data)
    return data
  },
})

function bcd(value: string, bytes: number, field: string): Buffer {
  if (typeof value !== 'string' || value.length !== bytes * 2 || !/^\d+$/.test(value)) invalidField(field, value)
  return encodeBcd(value, bytes)
}
function readBcd(data: Buffer, offset: number, bytes: number, field: string): string {
  try { return decodeBcd(data.subarray(offset, offset + bytes)) } catch (error) { invalidField(field, data.subarray(offset, offset + bytes), error) }
}
function ascii(value: string, bytes: number, field: string): Buffer {
  try { return encodeAscii(value, bytes) } catch (error) { invalidField(field, value, error) }
}
function readAscii(data: Buffer, offset: number, bytes: number, field: string): string {
  try { return decodeAscii(data.subarray(offset, offset + bytes)) } catch (error) { invalidField(field, data.subarray(offset, offset + bytes), error) }
}
function u8(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) invalidField(field, value)
  return value
}
function u8Range(value: number, minimum: number, maximum: number, field: string): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) invalidField(field, value)
  return value
}
function u16(value: number, field: string): Buffer {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) invalidField(field, value)
  const data = Buffer.alloc(2); data.writeUInt16LE(value, 0); return data
}
function readU16(data: Buffer, offset: number): number { return data.readUInt16LE(offset) }
function readU16Range(data: Buffer, offset: number, minimum: number, maximum: number, field: string): number {
  const value = readU16(data, offset)
  if (value < minimum || value > maximum) invalidField(field, value)
  return value
}
function parameterPower(value: number, field: string): number { return u16Range(value, 0, 9990, field) }
function parameterMinutes(value: number, field: string): number { return u16Range(value, 0, 999, field) }
function parameterFloatPower(value: number, field: string): number { return u16Range(value, 10, 500, field) }
function parameterFloatSeconds(value: number, field: string): number { return u16Range(value, 120, 10800, field) }
function parameterDeductionSeconds(value: number, field: string): number { return u16Range(value, 5, 3600, field) }
function parameterTemperature(value: number, field: string): number {
  if (!Number.isInteger(value) || (value !== 0xff && (value < 50 || value > 100))) invalidField(field, value)
  return value
}
function u16Range(value: number, minimum: number, maximum: number, field: string): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) invalidField(field, value)
  return value
}
function parameterRatio(value: number, field: string): number { return u8Range(value, 1, 100, field) }
function parameterOptionalRatio(value: number, field: string): number { return u8Range(value, 0, 100, field) }
function validatePrimaryGearPower(values: readonly number[]): readonly number[] {
  for (let index = 1; index < values.length; index += 1) {
    if (values[index] <= values[index - 1]) invalidField('gearPower.order', values)
  }
  return values
}
function u32(value: number, field: string): Buffer {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) invalidField(field, value)
  const data = Buffer.alloc(4); data.writeUInt32LE(value, 0); return data
}
function readU32(data: Buffer, offset: number): number { return data.readUInt32LE(offset) }
function port(value: number, field = 'portNo'): number {
  if (!Number.isInteger(value) || value < 1 || value > 0xff) invalidField(field, value)
  return value
}
function devicePort(value: number, field = 'portNo'): number {
  if (value !== 0xff) return port(value, field)
  return value
}
function time(value: string, field: string): Buffer { return bcd(value, 6, field) }
function readTime(data: Buffer, offset: number, field: string): string { return readBcd(data, offset, 6, field) }
function order(value: string, field = 'orderNo'): Buffer { return bcd(value, 8, field) }
function readOrder(data: Buffer, offset: number, field = 'orderNo'): string { return readBcd(data, offset, 8, field) }
function status(value: number, field: string): TwoWheelPortState {
  if (!portStateValues.includes(value as TwoWheelPortState)) invalidField(field, value)
  return value as TwoWheelPortState
}
function activeStatus(value: number, field: string): TwoWheelPortState {
  if (!activePortStateValues.includes(value as 0 | 1 | 3 | 4)) invalidField(field, value)
  return value as TwoWheelPortState
}
function oneOf<T extends number>(value: number, values: readonly T[], field: string): T {
  if (!values.includes(value as T)) invalidField(field, value)
  return value as T
}
function overallStatus(value: number, field = 'overallStatus'): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) invalidField(field, value)
  return value
}

export const twoWheelLoginCodec = codec<TwoWheelLogin>(TwoWheelCommand.LOGIN_REQUEST, 45, {
  decode: (data) => ({ mainboardId: readBcd(data, 0, 8, 'mainboardId'), hardwareVersion: readAscii(data, 8, 8, 'hardwareVersion'), softwareId: readAscii(data, 16, 8, 'softwareId'), softwareVersion: readU16(data, 24), moduleId: readBcd(data, 26, 8, 'moduleId'), simNumber: readBcd(data, 34, 10, 'simNumber'), signal: data[44] }),
  encode: (message) => Buffer.concat([bcd(message.mainboardId, 8, 'mainboardId'), ascii(message.hardwareVersion, 8, 'hardwareVersion'), ascii(message.softwareId, 8, 'softwareId'), u16(message.softwareVersion, 'softwareVersion'), bcd(message.moduleId, 8, 'moduleId'), bcd(message.simNumber, 10, 'simNumber'), Buffer.from([u8(message.signal, 'signal')])]),
})

export const twoWheelLoginResponseCodec = codec<TwoWheelLoginResponse>(TwoWheelCommand.LOGIN_RESPONSE, 7, {
  decode: (data) => ({ result: oneOf(data[0], [0, 1] as const, 'result'), time: readTime(data, 1, 'time') }),
  encode: (message) => Buffer.concat([Buffer.from([u8(message.result, 'result')]), time(message.time, 'time')]),
})

export const twoWheelRemoteControlCodec = codec<TwoWheelRemoteControl>(TwoWheelCommand.REMOTE_CONTROL, 10, {
  decode: (data) => ({ controlType: oneOf(data[0], [1, 2, 3] as const, 'controlType'), upgradeIdSelected: oneOf(data[1], [0, 1] as const, 'upgradeIdSelected'), upgradeId: readAscii(data, 2, 8, 'upgradeId') }),
  encode: (message) => Buffer.concat([Buffer.from([oneOf(message.controlType, [1, 2, 3] as const, 'controlType'), oneOf(message.upgradeIdSelected, [0, 1] as const, 'upgradeIdSelected')]), ascii(message.upgradeId, 8, 'upgradeId')]),
})
export const twoWheelRemoteControlResponseCodec = codec<TwoWheelRemoteControlResponse>(TwoWheelCommand.REMOTE_CONTROL_RESPONSE, 2, { decode: (data) => ({ controlType: oneOf(data[0], [1, 2, 3] as const, 'controlType'), result: oneOf(data[1], [0] as const, 'result') }), encode: (message) => Buffer.from([oneOf(message.controlType, [1, 2, 3] as const, 'controlType'), oneOf(message.result, [0] as const, 'result')]) })
export const twoWheelHeartbeatCodec = codec<TwoWheelHeartbeat>(TwoWheelCommand.HEARTBEAT, 17, { decode: (data) => ({ mainboardId: readBcd(data, 0, 8, 'mainboardId'), moduleId: readBcd(data, 8, 8, 'moduleId'), signal: data[16] }), encode: (message) => Buffer.concat([bcd(message.mainboardId, 8, 'mainboardId'), bcd(message.moduleId, 8, 'moduleId'), Buffer.from([u8(message.signal, 'signal')])]) })
export const twoWheelHeartbeatResponseCodec = codec<TwoWheelResult>(TwoWheelCommand.HEARTBEAT_RESPONSE, 1, { decode: (data) => ({ result: oneOf(data[0], [1] as const, 'result') }), encode: (message) => Buffer.from([oneOf(message.result, [1] as const, 'result')]) })
export const twoWheelIntervalCodec = codec<TwoWheelInterval>(TwoWheelCommand.HEARTBEAT_INTERVAL, 2, { decode: (data) => ({ intervalSeconds: readU16Range(data, 0, 1, 0xffff, 'intervalSeconds') }), encode: (message) => u16(u16Range(message.intervalSeconds, 1, 0xffff, 'intervalSeconds'), 'intervalSeconds') })
export const twoWheelIntervalResponseCodec = codec<TwoWheelResult>(TwoWheelCommand.HEARTBEAT_INTERVAL_RESPONSE, 1, { decode: (data) => ({ result: oneOf(data[0], [0, 1] as const, 'result') }), encode: (message) => Buffer.from([u8(message.result, 'result')]) })
export const twoWheelTimeRequestCodec = codec<TwoWheelTimeMessage>(TwoWheelCommand.TIME_REQUEST, 6, { decode: (data) => ({ time: readTime(data, 0, 'time') }), encode: (message) => time(message.time, 'time') })
export const twoWheelTimeResponseCodec = codec<TwoWheelTimeMessage>(TwoWheelCommand.TIME_RESPONSE, 6, { decode: (data) => ({ time: readTime(data, 0, 'time') }), encode: (message) => time(message.time, 'time') })

export const twoWheelAllPortStatusRequestCodec = codec<{ readonly flag: 0 | 0xfe }>(TwoWheelCommand.ALL_PORT_STATUS_REQUEST, 1, { decode: (data) => ({ flag: oneOf(data[0], [0, 0xfe] as const, 'flag') }), encode: (message) => Buffer.from([oneOf(message.flag, [0, 0xfe] as const, 'flag')]) })

function encodeTelemetry(value: TwoWheelPortTelemetry): Buffer {
  return Buffer.concat([Buffer.from([port(value.portNo)]), u16(value.remainingMinutes, 'remainingMinutes'), Buffer.from([u8(value.remainingSeconds, 'remainingSeconds')]), u16(value.elapsedMinutes, 'elapsedMinutes'), Buffer.from([u8(value.elapsedSeconds, 'elapsedSeconds')]), u16(value.remainingEnergy, 'remainingEnergy'), u16(value.chargedEnergy, 'chargedEnergy'), u16(value.instantaneousPower, 'instantaneousPower')])
}
function decodeTelemetry(data: Buffer, offset: number): TwoWheelPortTelemetry {
  return { portNo: port(data[offset], 'ports.portNo'), remainingMinutes: readU16(data, offset + 1), remainingSeconds: u8(data[offset + 3], 'ports.remainingSeconds'), elapsedMinutes: readU16(data, offset + 4), elapsedSeconds: u8(data[offset + 6], 'ports.elapsedSeconds'), remainingEnergy: readU16(data, offset + 7), chargedEnergy: readU16(data, offset + 9), instantaneousPower: readU16(data, offset + 11) }
}
const allPortStatusLength = (data: Buffer) => {
  if (data.length < 6) return false
  const portCount = data[4]
  if (portCount < 1 || portCount > 8) return false
  const baseLength = 6 + portCount
  if (data.length < baseLength) return false
  const chargingPortCount = data[5 + portCount]
  return portCount >= 1 && portCount <= 8 && chargingPortCount <= portCount &&
    (data.length === baseLength || data.length === baseLength + chargingPortCount * 13)
}
export const twoWheelAllPortStatusCodec = codec<TwoWheelAllPortStatus>(TwoWheelCommand.ALL_PORT_STATUS, allPortStatusLength, {
  decode: (data) => {
    const portCount = data[4]
    const chargingPortCount = data[5 + portCount]
    const portStates = Array.from({ length: portCount }, (_, index) => activeStatus(data[5 + index], `portStates[${index}]`))
    const hasTelemetry = data.length !== 6 + portCount
    const ports = hasTelemetry ? Array.from({ length: chargingPortCount }, (_, index) => decodeTelemetry(data, 6 + portCount + index * 13)) : []
    const seen = new Set<number>()
    for (const item of ports) {
      if (seen.has(item.portNo) || item.portNo < 1 || item.portNo > portCount || portStates[item.portNo - 1] !== 1) invalidField('ports', ports)
      seen.add(item.portNo)
    }
    return {
      overallStatus: overallStatus(data[0]), inputVoltage: readU16(data, 1), temperature: data[3] - 50,
      portCount,
      portStates,
      chargingPortCount,
      ports,
    }
  },
  encode: (message) => {
    if (message.portCount < 1 || message.portCount > 8 || message.portStates.length !== message.portCount)
      invalidField('portCount/portStates', message)
    const truncated = message.ports.length === 0 && message.chargingPortCount > 0
    if (message.chargingPortCount < 0 || message.chargingPortCount > message.portCount || (!truncated && message.ports.length !== message.chargingPortCount))
      invalidField('chargingPortCount/ports', message)
    const portData = truncated ? [] : message.ports.map((value) => {
      if (message.portStates[value.portNo - 1] !== 1) invalidField('ports', message.ports)
      return encodeTelemetry(value)
    })
    return Buffer.concat([
      Buffer.from([overallStatus(message.overallStatus)]),
      u16(message.inputVoltage, 'inputVoltage'),
      Buffer.from([u8(message.temperature + 50, 'temperature'), u8(message.portCount, 'portCount')]),
      Buffer.from(message.portStates.map((value, index) => activeStatus(value, `portStates[${index}]`))),
      Buffer.from([u8(message.chargingPortCount, 'chargingPortCount')]),
      ...portData,
    ])
  },
})
export const twoWheelPortRequestCodec = codec<TwoWheelPortRequest>(TwoWheelCommand.PORT_STATUS_REQUEST, 1, { decode: (data) => ({ portNo: port(data[0]) }), encode: (message) => Buffer.from([port(message.portNo)]) })

function decodePortStatus(data: Buffer): TwoWheelPortStatus
function decodePortStatus(data: Buffer, local: true): TwoWheelLocalStart
function decodePortStatus(data: Buffer, local = false): TwoWheelPortStatus | TwoWheelLocalStart {
  const result = {
    portNo: devicePort(data[0]),
    status: status(data[1], 'status'),
    orderNo: readOrder(data, 2),
    startTime: readTime(data, 10, 'startTime'),
    remainingMinutes: readU16(data, 16),
    remainingSeconds: u8(data[18], 'remainingSeconds'),
    chargeType: oneOf(data[19], [0, 1, 4] as const, 'chargeType'),
    elapsedMinutes: readU16(data, 20),
    elapsedSeconds: u8(data[22], 'elapsedSeconds'),
    consumptionType: local ? oneOf(data[23], [0, 1, 4] as const, 'consumptionType') : oneOf(data[23], [0, 1, 2, 3, 4] as const, 'consumptionType'),
    remainingEnergy: readU16(data, 24),
    chargedEnergy: readU16(data, 26),
    instantaneousPower: readU16(data, 28),
    gear: local ? oneOf(data[30], [1, 2, 3, 4, 5] as const, 'gear') : oneOf(data[30], [0, 1, 2, 3, 4] as const, 'gear'),
    amount: u8(data[31], 'amount'),
    cardNo: readU32(data, 32),
  }
  return result as TwoWheelPortStatus | TwoWheelLocalStart
}
function encodePortStatus(message: TwoWheelPortStatus): Buffer
function encodePortStatus(message: TwoWheelLocalStart, local: true): Buffer
function encodePortStatus(message: TwoWheelPortStatus | TwoWheelLocalStart, local = false): Buffer {
  const chargeType = oneOf(message.chargeType, [0, 1, 4] as const, 'chargeType')
  const consumptionType = local ? oneOf(message.consumptionType, [0, 1, 4] as const, 'consumptionType') : oneOf(message.consumptionType, [0, 1, 2, 3, 4] as const, 'consumptionType')
  const gear = local ? oneOf(message.gear, [1, 2, 3, 4, 5] as const, 'gear') : oneOf(message.gear, [0, 1, 2, 3, 4] as const, 'gear')
  return Buffer.concat([Buffer.from([devicePort(message.portNo), status(message.status, 'status')]), order(message.orderNo), time(message.startTime, 'startTime'), u16(message.remainingMinutes, 'remainingMinutes'), Buffer.from([u8(message.remainingSeconds, 'remainingSeconds'), chargeType]), u16(message.elapsedMinutes, 'elapsedMinutes'), Buffer.from([u8(message.elapsedSeconds, 'elapsedSeconds'), consumptionType]), u16(message.remainingEnergy, 'remainingEnergy'), u16(message.chargedEnergy, 'chargedEnergy'), u16(message.instantaneousPower, 'instantaneousPower'), Buffer.from([gear, u8(message.amount, 'amount')]), u32(message.cardNo, 'cardNo')])
}
export const twoWheelPortStatusCodec = codec<TwoWheelPortStatus>(TwoWheelCommand.PORT_STATUS, 36, { decode: decodePortStatus, encode: encodePortStatus })
export const twoWheelLocalStartCodec = codec<TwoWheelLocalStart>(TwoWheelCommand.LOCAL_START, 36, { decode: (data) => decodePortStatus(data, true), encode: (message) => encodePortStatus(message, true) })
export const twoWheelLocalStartResponseCodec = codec<TwoWheelResult & TwoWheelPortRequest>(TwoWheelCommand.LOCAL_START_RESPONSE, 2, { decode: (data) => ({ result: oneOf(data[0], [0] as const, 'result'), portNo: port(data[1]) }), encode: (message) => Buffer.from([oneOf(message.result, [0] as const, 'result'), port(message.portNo)]) })
export const twoWheelCardStartCodec = codec<TwoWheelCardStart>(TwoWheelCommand.CARD_START, 10, { decode: (data) => ({ portNo: port(data[0]), cardNo: readU32(data, 1), amount: u8(data[5], 'amount'), reserved: readU32(data, 6) }), encode: (message) => Buffer.concat([Buffer.from([port(message.portNo)]), u32(message.cardNo, 'cardNo'), Buffer.from([u8(message.amount, 'amount')]), u32(message.reserved, 'reserved')]) })
export const twoWheelCardStartFailureCodec = codec<TwoWheelCardStartFailure>(TwoWheelCommand.CARD_START_FAILURE, 9, { decode: (data) => ({ reason: oneOf(data[0], [0, 1] as const, 'reason'), cardNo: readU32(data, 1), balance: readU16(data, 5), reserved: readU16(data, 7) }), encode: (message) => Buffer.concat([Buffer.from([oneOf(message.reason, [0, 1] as const, 'reason')]), u32(message.cardNo, 'cardNo'), u16(message.balance, 'balance'), u16(message.reserved, 'reserved')]) })
export const twoWheelRemoteStartCodec = codec<TwoWheelRemoteStart>(TwoWheelCommand.REMOTE_START, 19, { decode: (data) => ({ portNo: port(data[0]), orderNo: readOrder(data, 1), chargeType: oneOf(data[9], [0, 1, 2, 3, 4] as const, 'chargeType'), consumptionType: oneOf(data[10], [2, 3] as const, 'consumptionType'), durationOrEnergy: readU16(data, 11), cardNo: readU32(data, 13), cardBalance: readU16(data, 17) }), encode: (message) => Buffer.concat([Buffer.from([port(message.portNo)]), order(message.orderNo), Buffer.from([oneOf(message.chargeType, [0, 1, 2, 3, 4] as const, 'chargeType'), oneOf(message.consumptionType, [2, 3] as const, 'consumptionType')]), u16(message.durationOrEnergy, 'durationOrEnergy'), u32(message.cardNo, 'cardNo'), u16(message.cardBalance, 'cardBalance')]) })
export const twoWheelRemoteStartResponseCodec = codec<TwoWheelRemoteStartResponse>(TwoWheelCommand.REMOTE_START_RESPONSE, 2, { decode: (data) => ({ controlType: oneOf(data[0], [0, 1, 2, 3] as const, 'controlType'), portNo: port(data[1]) }), encode: (message) => Buffer.from([oneOf(message.controlType, [0, 1, 2, 3] as const, 'controlType'), port(message.portNo)]) })
export const twoWheelRemoteStopCodec = codec<TwoWheelRemoteStop>(TwoWheelCommand.REMOTE_STOP, 1, { decode: (data) => ({ portNo: port(data[0]) }), encode: (message) => Buffer.from([port(message.portNo)]) })
export const twoWheelRemoteStopResponseCodec = codec<TwoWheelRemoteStopResponse>(TwoWheelCommand.REMOTE_STOP_RESPONSE, 2, { decode: (data) => ({ controlType: oneOf(data[0], [0, 1, 4, 10] as const, 'controlType'), portNo: port(data[1]) }), encode: (message) => Buffer.from([oneOf(message.controlType, [0, 1, 4, 10] as const, 'controlType'), port(message.portNo)]) })
export const twoWheelSettlementCodec = codec<TwoWheelSettlement>(TwoWheelCommand.SETTLEMENT, 44, {
  decode: (data) => ({ uploadFlag: u8(data[0], 'uploadFlag'), portNo: port(data[1]), orderNo: readOrder(data, 2), startTime: readTime(data, 10, 'startTime'), endTime: readTime(data, 16, 'endTime'), remainingMinutes: readU16(data, 22), remainingSeconds: u8(data[24], 'remainingSeconds'), chargeType: oneOf(data[25], CHARGE_TYPES, 'chargeType'), elapsedMinutes: readU16(data, 26), elapsedSeconds: u8(data[28], 'elapsedSeconds'), consumptionType: oneOf(data[29], ALL_CONSUMPTION_TYPES, 'consumptionType'), remainingEnergy: readU16(data, 30), chargedEnergy: readU16(data, 32), amount: readU16(data, 34), cardNo: readU32(data, 36), stopReason: oneOf(data[40], STOP_REASONS, 'stopReason'), gear: oneOf(data[41], B4_GEARS, 'gear'), endPower: readU16(data, 42) }),
  encode: (message) => Buffer.concat([Buffer.from([u8(message.uploadFlag, 'uploadFlag'), port(message.portNo)]), order(message.orderNo), time(message.startTime, 'startTime'), time(message.endTime, 'endTime'), u16(message.remainingMinutes, 'remainingMinutes'), Buffer.from([u8(message.remainingSeconds, 'remainingSeconds'), oneOf(message.chargeType, CHARGE_TYPES, 'chargeType')]), u16(message.elapsedMinutes, 'elapsedMinutes'), Buffer.from([u8(message.elapsedSeconds, 'elapsedSeconds'), oneOf(message.consumptionType, ALL_CONSUMPTION_TYPES, 'consumptionType')]), u16(message.remainingEnergy, 'remainingEnergy'), u16(message.chargedEnergy, 'chargedEnergy'), u16(message.amount, 'amount'), u32(message.cardNo, 'cardNo'), Buffer.from([oneOf(message.stopReason, STOP_REASONS, 'stopReason'), oneOf(message.gear, B4_GEARS, 'gear')]), u16(message.endPower, 'endPower')]),
})
export const twoWheelSettlementResponseCodec = codec<TwoWheelSettlementResponse>(TwoWheelCommand.SETTLEMENT_RESPONSE, 2, { decode: (data) => ({ result: oneOf(data[0], [0] as const, 'result'), portNo: port(data[1]) }), encode: (message) => Buffer.from([oneOf(message.result, [0] as const, 'result'), port(message.portNo)]) })
export const twoWheelFaultCodec = codec<TwoWheelFault>(TwoWheelCommand.FAULT, 5, { decode: (data) => ({ portNo: devicePort(data[0]), faultType: oneOf(data[1], [3, 4, 0xaa, 0xbb, 0xcc] as const, 'faultType'), temperature: data[2] - 50, voltage: readU16(data, 3) }), encode: (message) => Buffer.concat([Buffer.from([devicePort(message.portNo), oneOf(message.faultType, [3, 4, 0xaa, 0xbb, 0xcc] as const, 'faultType'), u8(message.temperature + 50, 'temperature')]), u16(message.voltage, 'voltage')]) })
export const twoWheelFaultResponseCodec = codec<TwoWheelFaultResponse>(TwoWheelCommand.FAULT_RESPONSE, 2, { decode: (data) => ({ result: oneOf(data[0], [0] as const, 'result'), portNo: devicePort(data[1]) }), encode: (message) => Buffer.from([oneOf(message.result, [0] as const, 'result'), devicePort(message.portNo)]) })
export const twoWheelStageReportCodec = codec<TwoWheelStageReport>(TwoWheelCommand.STAGE_REPORT, 9, { decode: (data) => ({ portNo: port(data[0]), currentStageMinutes: readU16(data, 1), currentGear: oneOf(data[3], B4_GEARS, 'currentGear'), nextStageMinutes: readU16(data, 4), nextGear: oneOf(data[6], B4_GEARS, 'nextGear'), stagePower: readU16(data, 7) }), encode: (message) => Buffer.concat([Buffer.from([port(message.portNo)]), u16(message.currentStageMinutes, 'currentStageMinutes'), Buffer.from([oneOf(message.currentGear, B4_GEARS, 'currentGear')]), u16(message.nextStageMinutes, 'nextStageMinutes'), Buffer.from([oneOf(message.nextGear, B4_GEARS, 'nextGear')]), u16(message.stagePower, 'stagePower')]) })

const parameterLength = 42
function fixedParameterArray(values: readonly number[], length: number, field: string): readonly number[] {
  if (values.length !== length) invalidField(field, values)
  return values
}
export const twoWheelParametersCodec = codec<TwoWheelParameters>(TwoWheelCommand.SET_PARAMETERS, parameterLength, {
  decode: (data) => {
    const stageRatio = [0, 1, 2, 3, 4].map((index) => parameterRatio(data[18 + index], `stageRatio[${index}]`))
    if (stageRatio[0] !== 100) invalidField('stageRatio[0]', stageRatio[0])
    const gearPower = validatePrimaryGearPower([0, 1, 2, 3, 4].map((index) => parameterPower(readU16(data, 8 + index * 2), `gearPower[${index}]`)))
    return {
      mode: oneOf(data[0], [0, 1, 2] as const, 'mode'),
      volume: oneOf(data[1], [0, 1, 2, 3, 4, 5, 6, 7, 8] as const, 'volume'),
      localCoinMinutes: parameterMinutes(readU16(data, 2), 'localCoinMinutes'), localCardMinutes: parameterMinutes(readU16(data, 4), 'localCardMinutes'),
      cardFee: u8Range(data[6], 0, 250, 'cardFee'), cardRefund: oneOf(data[7], [0, 1] as const, 'cardRefund'),
      gearPower,
      stageRatio,
      fullStop: oneOf(data[23], [0, 1] as const, 'fullStop'),
      floatPower: parameterFloatPower(readU16(data, 24), 'floatPower'),
      floatSeconds: parameterFloatSeconds(readU16(data, 26), 'floatSeconds'), deductionSeconds: parameterDeductionSeconds(readU16(data, 28), 'deductionSeconds'), password: readU16(data, 30),
      temperatureProtection: parameterTemperature(data[32], 'temperatureProtection'),
      extendedGearPower: [0, 1, 2].map((index) => parameterPower(readU16(data, 33 + index * 2), `extendedGearPower[${index}]`)),
      extendedStageRatio: [0, 1, 2].map((index) => parameterOptionalRatio(data[39 + index], `extendedStageRatio[${index}]`)),
    }
  },
  encode: (message) => {
    const gearPower = validatePrimaryGearPower(fixedParameterArray(message.gearPower, 5, 'gearPower').map((value, index) => parameterPower(value, `gearPower[${index}]`))).map((value, index) => u16(value, `gearPower[${index}]`))
    const stageRatio = fixedParameterArray(message.stageRatio, 5, 'stageRatio').map((value, index) => parameterRatio(value, `stageRatio[${index}]`))
    if (stageRatio[0] !== 100) invalidField('stageRatio[0]', stageRatio[0])
    const extendedGearPower = fixedParameterArray(message.extendedGearPower, 3, 'extendedGearPower').map((value, index) => u16(parameterPower(value, `extendedGearPower[${index}]`), `extendedGearPower[${index}]`))
    const extendedStageRatio = fixedParameterArray(message.extendedStageRatio, 3, 'extendedStageRatio').map((value, index) => parameterOptionalRatio(value, `extendedStageRatio[${index}]`))
    return Buffer.concat([
      Buffer.from([oneOf(message.mode, [0, 1, 2] as const, 'mode'), oneOf(message.volume, [0, 1, 2, 3, 4, 5, 6, 7, 8] as const, 'volume')]),
      u16(parameterMinutes(message.localCoinMinutes, 'localCoinMinutes'), 'localCoinMinutes'), u16(parameterMinutes(message.localCardMinutes, 'localCardMinutes'), 'localCardMinutes'),
      Buffer.from([u8Range(message.cardFee, 0, 250, 'cardFee'), oneOf(message.cardRefund, [0, 1] as const, 'cardRefund')]),
      ...gearPower, ...stageRatio.map((value, index) => Buffer.from([parameterRatio(value, `stageRatio[${index}]`)])),
      Buffer.from([oneOf(message.fullStop, [0, 1] as const, 'fullStop')]),
      u16(parameterFloatPower(message.floatPower, 'floatPower'), 'floatPower'), u16(parameterFloatSeconds(message.floatSeconds, 'floatSeconds'), 'floatSeconds'), u16(parameterDeductionSeconds(message.deductionSeconds, 'deductionSeconds'), 'deductionSeconds'), u16(message.password, 'password'),
      Buffer.from([parameterTemperature(message.temperatureProtection, 'temperatureProtection')]), ...extendedGearPower,
      ...extendedStageRatio.map((value, index) => Buffer.from([parameterOptionalRatio(value, `extendedStageRatio[${index}]`)])),
    ])
  },
})

export function twoWheelParameterErrorCode(error: unknown): number | undefined {
  if (!(error instanceof MessageValidationError)) return undefined
  const field = error.field ?? ''
  if (field === 'mode') return 1
  if (field === 'volume') return 2
  if (field === 'localCoinMinutes') return 3
  if (field === 'localCardMinutes') return 4
  if (field === 'cardFee') return 5
  if (field === 'cardRefund') return 6
  if (field.startsWith('gearPower') || field.startsWith('extendedGearPower')) return 7
  if (field.startsWith('stageRatio') || field.startsWith('extendedStageRatio')) return 8
  if (field === 'fullStop') return 9
  if (field === 'floatPower') return 10
  if (field === 'floatSeconds') return 11
  if (field === 'deductionSeconds') return 12
  if (field === 'temperatureProtection') return 13
  return undefined
}
export const twoWheelParametersResponseCodec = codec<TwoWheelResult>(TwoWheelCommand.SET_PARAMETERS_RESPONSE, 1, { decode: (data) => ({ result: oneOf(data[0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as const, 'result') }), encode: (message) => Buffer.from([oneOf(message.result, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as const, 'result')]) })
export const twoWheelParameterControlCodec = codec<TwoWheelParameterControl>(TwoWheelCommand.READ_PARAMETERS, 1, { decode: (data) => ({ controlType: oneOf(data[0], [0] as const, 'controlType') }), encode: (message) => Buffer.from([oneOf(message.controlType, [0] as const, 'controlType')]) })
export const twoWheelParameterControlResponseCodec = codec<TwoWheelParameters>(TwoWheelCommand.READ_PARAMETERS_RESPONSE, parameterLength, { decode: (data) => twoWheelParametersCodec.decode(data), encode: (message) => twoWheelParametersCodec.encode(message) })
export const twoWheelPlatformParameterCodec = codec<TwoWheelParameterControl>(TwoWheelCommand.PLATFORM_PARAMETERS, 1, { decode: (data) => ({ controlType: oneOf(data[0], [0] as const, 'controlType') }), encode: (message) => Buffer.from([oneOf(message.controlType, [0] as const, 'controlType')]) })
export const twoWheelCardBalanceCodec = codec<TwoWheelCardBalanceRequest>(TwoWheelCommand.CARD_BALANCE, 5, { decode: (data) => ({ controlType: oneOf(data[0], [0] as const, 'controlType'), cardNo: readU32(data, 1) }), encode: (message) => Buffer.concat([Buffer.from([oneOf(message.controlType, [0] as const, 'controlType')]), u32(message.cardNo, 'cardNo')]) })
export const twoWheelCardBalanceResponseCodec = codec<TwoWheelCardBalanceResponse>(TwoWheelCommand.CARD_BALANCE_RESPONSE, 7, { decode: (data) => ({ controlType: oneOf(data[0], [0, 1] as const, 'controlType'), cardNo: readU32(data, 1), balance: readU16(data, 5) }), encode: (message) => Buffer.concat([Buffer.from([oneOf(message.controlType, [0, 1] as const, 'controlType')]), u32(message.cardNo, 'cardNo'), u16(message.balance, 'balance')]) })

export const twoWheelCodecMap: Readonly<Record<number, TwoWheelMessageCodec<unknown>>> = Object.freeze({
  [TwoWheelCommand.LOGIN_REQUEST]: twoWheelLoginCodec,
  [TwoWheelCommand.LOGIN_RESPONSE]: twoWheelLoginResponseCodec,
  [TwoWheelCommand.REMOTE_CONTROL]: twoWheelRemoteControlCodec,
  [TwoWheelCommand.REMOTE_CONTROL_RESPONSE]: twoWheelRemoteControlResponseCodec,
  [TwoWheelCommand.HEARTBEAT]: twoWheelHeartbeatCodec,
  [TwoWheelCommand.HEARTBEAT_RESPONSE]: twoWheelHeartbeatResponseCodec,
  [TwoWheelCommand.HEARTBEAT_INTERVAL]: twoWheelIntervalCodec,
  [TwoWheelCommand.HEARTBEAT_INTERVAL_RESPONSE]: twoWheelIntervalResponseCodec,
  [TwoWheelCommand.TIME_REQUEST]: twoWheelTimeRequestCodec,
  [TwoWheelCommand.TIME_RESPONSE]: twoWheelTimeResponseCodec,
  [TwoWheelCommand.ALL_PORT_STATUS_REQUEST]: twoWheelAllPortStatusRequestCodec,
  [TwoWheelCommand.ALL_PORT_STATUS]: twoWheelAllPortStatusCodec,
  [TwoWheelCommand.PORT_STATUS_REQUEST]: twoWheelPortRequestCodec,
  [TwoWheelCommand.PORT_STATUS]: twoWheelPortStatusCodec,
  [TwoWheelCommand.LOCAL_START]: twoWheelLocalStartCodec,
  [TwoWheelCommand.LOCAL_START_RESPONSE]: twoWheelLocalStartResponseCodec,
  [TwoWheelCommand.CARD_START]: twoWheelCardStartCodec,
  [TwoWheelCommand.CARD_START_FAILURE]: twoWheelCardStartFailureCodec,
  [TwoWheelCommand.REMOTE_START]: twoWheelRemoteStartCodec,
  [TwoWheelCommand.REMOTE_START_RESPONSE]: twoWheelRemoteStartResponseCodec,
  [TwoWheelCommand.REMOTE_STOP]: twoWheelRemoteStopCodec,
  [TwoWheelCommand.REMOTE_STOP_RESPONSE]: twoWheelRemoteStopResponseCodec,
  [TwoWheelCommand.SETTLEMENT]: twoWheelSettlementCodec,
  [TwoWheelCommand.SETTLEMENT_RESPONSE]: twoWheelSettlementResponseCodec,
  [TwoWheelCommand.FAULT]: twoWheelFaultCodec,
  [TwoWheelCommand.FAULT_RESPONSE]: twoWheelFaultResponseCodec,
  [TwoWheelCommand.STAGE_REPORT]: twoWheelStageReportCodec,
  [TwoWheelCommand.SET_PARAMETERS]: twoWheelParametersCodec,
  [TwoWheelCommand.SET_PARAMETERS_RESPONSE]: twoWheelParametersResponseCodec,
  [TwoWheelCommand.READ_PARAMETERS]: twoWheelParameterControlCodec,
  [TwoWheelCommand.READ_PARAMETERS_RESPONSE]: twoWheelParameterControlResponseCodec,
  [TwoWheelCommand.PLATFORM_PARAMETERS]: twoWheelPlatformParameterCodec,
  [TwoWheelCommand.CARD_BALANCE]: twoWheelCardBalanceCodec,
  [TwoWheelCommand.CARD_BALANCE_RESPONSE]: twoWheelCardBalanceResponseCodec,
})
