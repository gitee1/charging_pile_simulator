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

  it('rejects a zero-width field', () => {
    expect(() => encodeBcd('', 0)).toThrow()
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

  it('round-trips the uint64 maximum', () => {
    const maximum = 0xffff_ffff_ffff_ffffn

    expect(readUIntLE(writeUIntLE(maximum, 8), 0, 8)).toBe(maximum)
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

  it('rejects a zero-width field', () => {
    expect(() => encodeAscii('', 0)).toThrow()
  })
})

describe('CP56Time2a timestamps', () => {
  const protocolExample = (): Buffer => Buffer.from('98b70e11300314', 'hex')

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

  it('decodes the SU flag without changing the local hour', () => {
    const encoded = protocolExample()
    encoded[3] |= 0x80

    expect(decodeCp56Time2a(encoded).getTime()).toBe(new Date(2020, 2, 16, 17, 14, 47).getTime())
  })

  it('encodes SU and all reserved bits as zero', () => {
    const encoded = encodeCp56Time2a(new Date(2020, 2, 16, 17, 14, 47))

    expect(encoded[2] & 0xc0).toBe(0)
    expect(encoded[3] & 0xe0).toBe(0)
    expect(encoded[5] & 0xf0).toBe(0)
    expect(encoded[6] & 0x80).toBe(0)
  })

  it('rejects an invalid width', () => {
    expect(() => decodeCp56Time2a(Buffer.alloc(6))).toThrow()
  })

  it('rejects the reserved minute bit', () => {
    const encoded = protocolExample()
    encoded[2] |= 0x40

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it.each([
    ['20', 0x20],
    ['40', 0x40],
  ])('rejects reserved hour bit 0x%s', (_hex, reservedBit) => {
    const encoded = protocolExample()
    encoded[3] |= reservedBit

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it('rejects an invalid day field', () => {
    const encoded = protocolExample()
    encoded[4] &= 0xe0

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it('rejects zero weekday bits in the day field', () => {
    const encoded = protocolExample()
    encoded[4] = 16

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it.each([
    ['10', 0x10],
    ['20', 0x20],
    ['40', 0x40],
    ['80', 0x80],
  ])('rejects reserved month bit 0x%s', (_hex, reservedBit) => {
    const encoded = protocolExample()
    encoded[5] |= reservedBit

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it('rejects the reserved year bit', () => {
    const encoded = protocolExample()
    encoded[6] |= 0x80

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it('rejects milliseconds beyond the minute', () => {
    const encoded = protocolExample()
    encoded.writeUInt16LE(60_000, 0)

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it('rejects February 31 even with a valid weekday field', () => {
    const encoded = protocolExample()
    encoded[4] = (1 << 5) | 31
    encoded[5] = 2

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it('rejects a valid date with an incorrect nonzero weekday', () => {
    const encoded = protocolExample()
    encoded[4] = (2 << 5) | 16

    expect(() => decodeCp56Time2a(encoded)).toThrow()
  })

  it('rejects invalid dates on encode', () => {
    expect(() => encodeCp56Time2a(new Date(Number.NaN))).toThrow()
    expect(() => encodeCp56Time2a(new Date(1999, 0, 1))).toThrow()
  })
})
