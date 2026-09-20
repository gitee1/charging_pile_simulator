import { describe, expect, it } from 'vitest'

import { decodeTwoWheelFrame, encodeTwoWheelFrame, TwoWheelFrameError } from '../../../src/core/protocol/two-wheel-frame'
import { TwoWheelStreamDecoder } from '../../../src/core/protocol/two-wheel-stream-decoder'

const SESSION_ID = Buffer.from('010203040506', 'hex')

describe('two-wheel frame', () => {
  it('encodes LEN and XOR over the documented fields', () => {
    const wire = encodeTwoWheelFrame({ command: 0xa4, sessionId: SESSION_ID, data: Buffer.from('001122', 'hex') })
    expect(wire.toString('hex')).toBe('ee0ba40102030405060011229b')
    expect(decodeTwoWheelFrame(wire)).toMatchObject({ command: 0xa4, sessionId: SESSION_ID, data: Buffer.from('001122', 'hex') })
  })

  it('splits concatenated and partial TCP chunks', () => {
    const first = encodeTwoWheelFrame({ command: 0xa5, sessionId: SESSION_ID, data: Buffer.from([1]) })
    const second = encodeTwoWheelFrame({ command: 0xb0, sessionId: SESSION_ID, data: Buffer.from([0]) })
    const decoder = new TwoWheelStreamDecoder()
    expect(decoder.push(Buffer.concat([Buffer.from([0x00, 0x7f]), first.subarray(0, 4)]))).toHaveLength(0)
    expect(decoder.push(Buffer.concat([first.subarray(4), second]))).toHaveLength(2)
  })

  it('reports checksum failures and continues with the next frame', () => {
    const broken = encodeTwoWheelFrame({ command: 0xa5, sessionId: SESSION_ID, data: Buffer.from([1]) })
    broken[broken.length - 1] ^= 0xff
    const valid = encodeTwoWheelFrame({ command: 0xa5, sessionId: SESSION_ID, data: Buffer.from([0]) })
    const result = new TwoWheelStreamDecoder().push(Buffer.concat([broken, valid]))
    expect(result[0]?.ok).toBe(false)
    if (result[0]?.ok === false) expect(result[0].error).toBeInstanceOf(TwoWheelFrameError)
    expect(result[1]?.ok).toBe(true)
  })
})
