import { describe, expect, it } from 'vitest'

import {
  decodeAscii,
  decodeBcd,
  decodeCp56Time2a,
  encodeAscii,
  encodeBcd,
  encodeCp56Time2a,
  readUIntLE,
  writeUIntLE,
} from '../../../src/core/protocol/bytes'

describe('BCD fields', () => {
  it('encodes and decodes exact-width digits while preserving leading zeroes', () => {
    const encoded = encodeBcd('03201020000001', 7)

    expect(encoded.toString('hex')).toBe('03201020000001')
    expect(decodeBcd(encoded)).toBe('03201020000001')
  })

  it.each([
    ['123', 2],
    ['12345x', 3],
  ])('rejects invalid BCD input %s', (value, bytes) => {
    expect(() => encodeBcd(value, bytes)).toThrow()
  })

  it('rejects invalid BCD nibbles', () => {
    expect(() => decodeBcd(Buffer.from([0x1a]))).toThrow()
    expect(() => decodeBcd(Buffer.from([0xb1]))).toThrow()
  })

  it('supports fixed BCD fields wider than integer fields', () => {
    expect(encodeBcd('123456789012345678', 9).toString('hex')).toBe('123456789012345678')
  })
})

describe('little-endian unsigned integers', () => {
  it.each([2, 4, 5, 8])('round-trips a %i-byte field', (bytes) => {
    const value = (1n << BigInt(bytes * 8 - 1)) + 0x1234n
    const encoded = writeUIntLE(value, bytes)

    expect(encoded).toHaveLength(bytes)
    expect(readUIntLE(encoded, 0, bytes)).toBe(value)
  })

  it('reads at an offset', () => {
    expect(readUIntLE(Buffer.from('aabb78563412cc', 'hex'), 2, 4)).toBe(0x12345678n)
  })

  it('rejects invalid widths, ranges and offsets', () => {
    expect(() => readUIntLE(Buffer.alloc(8), 0, 0)).toThrow()
    expect(() => readUIntLE(Buffer.alloc(8), 0, 9)).toThrow()
    expect(() => readUIntLE(Buffer.alloc(2), 1, 2)).toThrow()
    expect(() => readUIntLE(Buffer.alloc(2), -1, 2)).toThrow()
    expect(() => writeUIntLE(-1n, 2)).toThrow()
    expect(() => writeUIntLE(0x1_0000n, 2)).toThrow()
  })
})

describe('fixed-width ASCII fields', () => {
  it('pads with trailing NUL bytes and strips them on decode', () => {
    const encoded = encodeAscii('YKC-01', 8)

    expect(encoded.toString('hex')).toBe('594b432d30310000')
    expect(decodeAscii(encoded)).toBe('YKC-01')
  })

  it('rejects overflow and non-printable or non-ASCII input', () => {
    expect(() => encodeAscii('TOO-LONG', 3)).toThrow()
    expect(() => encodeAscii('line\n', 8)).toThrow()
    expect(() => encodeAscii('充电', 8)).toThrow()
  })

  it('rejects malformed padding and invalid decoded bytes', () => {
    expect(() => decodeAscii(Buffer.from([0x41, 0x00, 0x42]))).toThrow()
    expect(() => decodeAscii(Buffer.from([0x1f]))).toThrow()
    expect(() => decodeAscii(Buffer.from([0x80]))).toThrow()
  })

  it('supports ASCII fields wider than integer fields', () => {
    expect(decodeAscii(encodeAscii('YKC-CHARGER', 16))).toBe('YKC-CHARGER')
  })
})

describe('CP56Time2a timestamps', () => {
  it('round-trips the protocol example using local calendar components', () => {
    const date = new Date(2020, 2, 16, 17, 14, 47, 0)
    const encoded = encodeCp56Time2a(date)

    expect(encoded.toString('hex')).toBe('98b70e11300314')
    expect(decodeCp56Time2a(encoded).getTime()).toBe(date.getTime())
  })

  it('preserves nonzero milliseconds and Sunday weekday', () => {
    const date = new Date(2031, 10, 9, 6, 5, 4, 321)
    const encoded = encodeCp56Time2a(date)

    expect(encoded[4] >> 5).toBe(7)
    expect(decodeCp56Time2a(encoded).getTime()).toBe(date.getTime())
  })

  it('rejects invalid widths, reserved bits, ranges and impossible dates', () => {
    expect(() => decodeCp56Time2a(Buffer.alloc(6))).toThrow()
    expect(() => decodeCp56Time2a(Buffer.from('00008000010120', 'hex'))).toThrow()
    expect(() => decodeCp56Time2a(Buffer.from('00000000110120', 'hex'))).toThrow()
    expect(() => decodeCp56Time2a(Buffer.from('000000001f0220', 'hex'))).toThrow()
    expect(() => encodeCp56Time2a(new Date(Number.NaN))).toThrow()
    expect(() => encodeCp56Time2a(new Date(1999, 0, 1))).toThrow()
  })
})
