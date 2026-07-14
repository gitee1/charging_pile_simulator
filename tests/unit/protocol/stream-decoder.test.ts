import { describe, expect, it } from 'vitest'

import { encodeFrame } from '../../../src/core/protocol/frame'
import {
  FrameStreamDecoder,
  MAX_RETAINED_BYTES,
  type FrameStreamResult,
} from '../../../src/core/protocol/stream-decoder'

function frame(sequence: number, type = 0x03): Buffer {
  return encodeFrame({ sequence, encryption: 0, type, body: Buffer.from([sequence & 0xff]) })
}

function valid(results: FrameStreamResult[]): number[] {
  return results.filter((result) => result.ok).map((result) => result.frame.sequence)
}

function errors(results: FrameStreamResult[]): string[] {
  return results.filter((result) => !result.ok).map((result) => result.error.code)
}

describe('FrameStreamDecoder', () => {
  it('assembles a frame received one byte at a time', () => {
    const decoder = new FrameStreamDecoder()
    const wire = frame(17)
    const results = [...wire].flatMap((byte) => decoder.push(Buffer.from([byte])))

    expect(valid(results)).toEqual([17])
    expect(errors(results)).toEqual([])
    expect(decoder.bufferedBytes).toBe(0)
  })

  it('returns two frames from one chunk in wire order', () => {
    const decoder = new FrameStreamDecoder()

    expect(valid(decoder.push(Buffer.concat([frame(1), frame(2)])))).toEqual([1, 2])
  })

  it('reports and skips arbitrary garbage before a valid frame', () => {
    const decoder = new FrameStreamDecoder()
    const results = decoder.push(Buffer.concat([Buffer.from('001122ff', 'hex'), frame(3)]))

    expect(results.map((result) => (result.ok ? result.frame.sequence : result.error.code))).toEqual([
      'BAD_START',
      3,
    ])
  })

  it('retains an incomplete frame and ignores empty chunks', () => {
    const decoder = new FrameStreamDecoder()
    const wire = frame(4)

    expect(decoder.push(wire.subarray(0, 5))).toEqual([])
    expect(decoder.bufferedBytes).toBe(5)
    expect(decoder.push(Buffer.alloc(0))).toEqual([])
    expect(valid(decoder.push(wire.subarray(5)))).toEqual([4])
  })

  it('recovers from a bad CRC and does not lose the following valid frame', () => {
    const decoder = new FrameStreamDecoder()
    const bad = frame(5)
    bad[bad.length - 1] ^= 0xff

    const results = decoder.push(Buffer.concat([bad, frame(6)]))

    expect(errors(results)).toContain('CRC_MISMATCH')
    expect(valid(results)).toEqual([6])
  })

  it('recovers from a declared data length over 200', () => {
    const decoder = new FrameStreamDecoder()
    const oversizedHeaderAndGarbage = Buffer.from([0x68, 201, 0x01, 0x02, 0x03])

    const results = decoder.push(Buffer.concat([oversizedHeaderAndGarbage, frame(7)]))

    expect(errors(results)).toContain('DATA_LENGTH')
    expect(valid(results)).toEqual([7])
  })

  it('does not skip a valid frame nested after a malformed candidate start', () => {
    const decoder = new FrameStreamDecoder()
    const misleadingPrefix = Buffer.from([0x68, 12, 0x01, 0x02, 0x00, 0x03])

    const results = decoder.push(Buffer.concat([misleadingPrefix, frame(9), Buffer.alloc(1)]))

    expect(errors(results)).toContain('CRC_MISMATCH')
    expect(valid(results)).toEqual([9])
  })

  it('never retains unbounded garbage', () => {
    const decoder = new FrameStreamDecoder()
    const garbage = Buffer.alloc(MAX_RETAINED_BYTES * 10, 0x55)

    expect(errors(decoder.push(garbage))).toEqual(['BAD_START'])
    expect(decoder.bufferedBytes).toBeLessThanOrEqual(MAX_RETAINED_BYTES)
    expect(valid(decoder.push(frame(8)))).toEqual([8])
  })
})
