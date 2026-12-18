import { Buffer } from 'node:buffer'

import { crc16Modbus } from './crc16'

const FRAME_START = 0x68
const FRAME_FIELDS_LENGTH = 4
const MAX_DATA_LENGTH = 200
export const MAX_FRAME_BODY_LENGTH = MAX_DATA_LENGTH - FRAME_FIELDS_LENGTH

export type FrameErrorCode =
  | 'BAD_START'
  | 'TOTAL_LENGTH'
  | 'DATA_LENGTH'
  | 'ENCRYPTION'
  | 'CRC_MISMATCH'
  | 'INVALID_ARGUMENT'

export class FrameValidationError extends Error {
  readonly category = 'frame' as const

  constructor(
    readonly code: FrameErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'FrameValidationError'
  }
}

export interface FrameInput {
  sequence: number
  encryption: number
  type: number
  body: Buffer
}

export interface DecodedFrame {
  sequence: number
  encryption: 0
  type: number
  body: Buffer
}

function fail(code: FrameErrorCode, message: string): never {
  throw new FrameValidationError(code, message)
}

function isUint(value: number, maximum: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= maximum
}

export function encodeFrame(input: FrameInput): Buffer {
  if (!isUint(input.sequence, 0xffff) || !isUint(input.type, 0xff) || !Buffer.isBuffer(input.body)) {
    fail('INVALID_ARGUMENT', 'Sequence, type or body is invalid')
  }
  if (input.encryption !== 0) {
    fail('ENCRYPTION', 'Only unencrypted YKC frames are supported')
  }

  const dataLength = FRAME_FIELDS_LENGTH + input.body.length
  if (dataLength > MAX_DATA_LENGTH) {
    fail('DATA_LENGTH', 'Frame data length exceeds 200 bytes')
  }

  const crcPayload = Buffer.alloc(dataLength)
  crcPayload.writeUInt16LE(input.sequence, 0)
  crcPayload[2] = input.encryption
  crcPayload[3] = input.type
  input.body.copy(crcPayload, FRAME_FIELDS_LENGTH)

  return Buffer.concat([Buffer.from([FRAME_START, dataLength]), crcPayload, crc16Modbus(crcPayload)])
}

export function decodeFrame(wire: Buffer): DecodedFrame {
  if (wire.length === 0 || wire[0] !== FRAME_START) {
    fail('BAD_START', 'Frame must start with 0x68')
  }
  if (wire.length < 2) {
    fail('TOTAL_LENGTH', 'Frame is missing its data length')
  }

  const dataLength = wire[1]
  if (dataLength < FRAME_FIELDS_LENGTH || dataLength > MAX_DATA_LENGTH) {
    fail('DATA_LENGTH', 'Frame data length must be from 4 to 200 bytes')
  }
  if (wire.length !== dataLength + 4) {
    fail('TOTAL_LENGTH', 'Frame total length does not match its declaration')
  }
  if (wire[4] !== 0) {
    fail('ENCRYPTION', 'Only unencrypted YKC frames are supported')
  }

  const crcPayload = wire.subarray(2, 2 + dataLength)
  const expectedCrc = crc16Modbus(crcPayload)
  const actualCrc = wire.subarray(2 + dataLength)
  if (!actualCrc.equals(expectedCrc)) {
    fail('CRC_MISMATCH', 'Frame CRC does not match its payload')
  }

  return {
    sequence: wire.readUInt16LE(2),
    encryption: 0,
    type: wire[5],
    body: Buffer.from(wire.subarray(6, 2 + dataLength)),
  }
}
