import { describe, expect, it } from 'vitest'

import { crc16Modbus } from '../../../src/core/protocol/crc16'
import {
  decodeFrame,
  encodeFrame,
  FrameValidationError,
  type FrameErrorCode,
} from '../../../src/core/protocol/frame'

const SAMPLE_HEX = '680c000000025503141278230500da4c'

function expectFrameError(action: () => unknown, code: FrameErrorCode): void {
  try {
    action()
    throw new Error('Expected frame validation to fail')
  } catch (error) {
    expect(error).toBeInstanceOf(FrameValidationError)
    expect(error).toMatchObject({ category: 'frame', code })
  }
}

describe('CRC-16/MODBUS', () => {
  it('matches the exact login response wire CRC', () => {
    expect(crc16Modbus(Buffer.from('000000025503141278230500', 'hex')).toString('hex')).toBe(
      'da4c',
    )
  })

  it('uses the standard initial value for empty input', () => {
    expect(crc16Modbus(Buffer.alloc(0)).toString('hex')).toBe('ffff')
  })

  it('matches a standard MODBUS vector', () => {
    expect(crc16Modbus(Buffer.from('123456789', 'ascii')).toString('hex')).toBe('374b')
  })
})

describe('YKC v1.6 frames', () => {
  it('decodes and exactly re-encodes the login response sample', () => {
    const wire = Buffer.from(SAMPLE_HEX, 'hex')
    const decoded = decodeFrame(wire)

    expect(decoded).toEqual({
      sequence: 0,
      encryption: 0,
      type: 0x02,
      body: Buffer.from('5503141278230500', 'hex'),
    })
    expect(encodeFrame(decoded).equals(wire)).toBe(true)
  })

  it('round-trips active sequence and type limits', () => {
    const wire = encodeFrame({
      sequence: 0xffff,
      encryption: 0,
      type: 0xff,
      body: Buffer.alloc(196, 0xa5),
    })

    expect(wire[1]).toBe(200)
    expect(decodeFrame(wire)).toEqual({
      sequence: 0xffff,
      encryption: 0,
      type: 0xff,
      body: Buffer.alloc(196, 0xa5),
    })
  })

  it('round-trips the minimum data length with an empty body', () => {
    const wire = encodeFrame({ sequence: 0, encryption: 0, type: 0, body: Buffer.alloc(0) })

    expect(wire[1]).toBe(4)
    expect(decodeFrame(wire).body).toEqual(Buffer.alloc(0))
  })

  it('rejects malformed wire data with stable error codes', () => {
    expectFrameError(() => decodeFrame(Buffer.from('6704000000010000', 'hex')), 'BAD_START')
    expectFrameError(() => decodeFrame(Buffer.from('68040000000100', 'hex')), 'TOTAL_LENGTH')
    expectFrameError(() => decodeFrame(Buffer.from('68c9000000010000', 'hex')), 'DATA_LENGTH')
    expectFrameError(() => decodeFrame(Buffer.from('6804000001010000', 'hex')), 'ENCRYPTION')

    const badCrc = Buffer.from(SAMPLE_HEX, 'hex')
    badCrc[badCrc.length - 1] ^= 0xff
    expectFrameError(() => decodeFrame(badCrc), 'CRC_MISMATCH')
  })

  it('rejects invalid encode arguments with a stable error code', () => {
    expectFrameError(
      () => encodeFrame({ sequence: -1, encryption: 0, type: 1, body: Buffer.alloc(0) }),
      'INVALID_ARGUMENT',
    )
    expectFrameError(
      () => encodeFrame({ sequence: 1, encryption: 1, type: 1, body: Buffer.alloc(0) }),
      'ENCRYPTION',
    )
    expectFrameError(
      () => encodeFrame({ sequence: 1, encryption: 0, type: 256, body: Buffer.alloc(0) }),
      'INVALID_ARGUMENT',
    )
    expectFrameError(
      () => encodeFrame({ sequence: 1, encryption: 0, type: 1, body: Buffer.alloc(197) }),
      'DATA_LENGTH',
    )
  })
})
