import { Buffer } from 'node:buffer'

export const TWO_WHEEL_SOP = 0xee
export const TWO_WHEEL_SESSION_ID_BYTES = 6
export const TWO_WHEEL_MIN_LEN = 8

export type TwoWheelFrameErrorCode =
  | 'INVALID_SOP'
  | 'INVALID_LENGTH'
  | 'INCOMPLETE_FRAME'
  | 'CHECKSUM_MISMATCH'
  | 'INVALID_COMMAND'
  | 'INVALID_SESSION_ID'

export class TwoWheelFrameError extends Error {
  constructor(
    readonly code: TwoWheelFrameErrorCode,
    message: string,
    readonly raw?: Buffer,
  ) {
    super(message)
    this.name = 'TwoWheelFrameError'
  }
}

export interface TwoWheelFrame {
  readonly command: number
  readonly sessionId: Buffer
  readonly data: Buffer
}

export interface DecodedTwoWheelFrame extends TwoWheelFrame {
  readonly wire: Buffer
  readonly checksum: number
}

export function twoWheelChecksum(value: Buffer): number {
  let checksum = 0
  for (const byte of value) checksum ^= byte
  return checksum
}

export function encodeTwoWheelFrame(frame: TwoWheelFrame): Buffer {
  assertCommand(frame.command)
  assertSessionId(frame.sessionId)
  if (!Buffer.isBuffer(frame.data)) throw new TypeError('Two-wheel frame data must be a Buffer')
  const length = 1 + TWO_WHEEL_SESSION_ID_BYTES + frame.data.length + 1
  if (length < TWO_WHEEL_MIN_LEN || length > 0xff) {
    throw new RangeError('Two-wheel frame data is too large')
  }
  const wire = Buffer.alloc(length + 2)
  wire[0] = TWO_WHEEL_SOP
  wire[1] = length
  wire[2] = frame.command
  frame.sessionId.copy(wire, 3)
  frame.data.copy(wire, 3 + TWO_WHEEL_SESSION_ID_BYTES)
  wire[wire.length - 1] = twoWheelChecksum(wire.subarray(1, wire.length - 1))
  return wire
}

export function decodeTwoWheelFrame(wire: Buffer): DecodedTwoWheelFrame {
  if (!Buffer.isBuffer(wire) || wire.length < 2) {
    throw new TwoWheelFrameError('INCOMPLETE_FRAME', 'Two-wheel frame is incomplete', wire)
  }
  if (wire[0] !== TWO_WHEEL_SOP) {
    throw new TwoWheelFrameError('INVALID_SOP', 'Two-wheel frame has an invalid SOP', wire)
  }
  const length = wire[1]
  if (length < TWO_WHEEL_MIN_LEN) {
    throw new TwoWheelFrameError('INVALID_LENGTH', 'Two-wheel frame LEN is too small', wire)
  }
  if (wire.length !== length + 2) {
    throw new TwoWheelFrameError('INCOMPLETE_FRAME', 'Two-wheel frame length does not match LEN', wire)
  }
  const command = wire[2]
  const sessionId = Buffer.from(wire.subarray(3, 3 + TWO_WHEEL_SESSION_ID_BYTES))
  const data = Buffer.from(wire.subarray(3 + TWO_WHEEL_SESSION_ID_BYTES, wire.length - 1))
  const checksum = wire[wire.length - 1]
  const expected = twoWheelChecksum(wire.subarray(1, wire.length - 1))
  if (checksum !== expected) {
    throw new TwoWheelFrameError('CHECKSUM_MISMATCH', 'Two-wheel frame checksum does not match', wire)
  }
  return { command, sessionId, data, wire: Buffer.from(wire), checksum }
}

function assertCommand(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    throw new TwoWheelFrameError('INVALID_COMMAND', 'Two-wheel command must be a byte')
  }
}

function assertSessionId(value: Buffer): void {
  if (!Buffer.isBuffer(value) || value.length !== TWO_WHEEL_SESSION_ID_BYTES) {
    throw new TwoWheelFrameError('INVALID_SESSION_ID', 'Two-wheel SESSION_ID must be 6 bytes')
  }
}
