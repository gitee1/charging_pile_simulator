import { describe, expect, it } from 'vitest'

import { decodeFrame, encodeFrame } from '../../../src/core/protocol/frame'
import {
  billingModelRequestCodec,
  billingModelResponseCodec,
  billingModelVerifyRequestCodec,
  billingModelVerifyResponseCodec,
  heartbeatRequestCodec,
  heartbeatResponseCodec,
  loginRequestCodec,
  loginResponseCodec,
  MessageValidationError,
  type MessageErrorCode,
  type MessageCodec,
} from '../../../src/core/protocol/messages'
import {
  DISTINCT_RATES,
  EXACT_SAMPLE_FRAMES,
  MIXED_PERIODS,
  PROTOCOL_SAMPLES,
  SAMPLE_GUN_CODE,
  SAMPLE_MODEL_CODE,
  SAMPLE_PILE_CODE,
} from '../../fixtures/protocol-samples'

function body(name: keyof typeof PROTOCOL_SAMPLES): Buffer {
  return Buffer.from(PROTOCOL_SAMPLES[name].bodyHex, 'hex')
}

function expectMessageError(
  action: () => unknown,
  code: MessageErrorCode,
): void {
  try {
    action()
    throw new Error('Expected message validation to fail')
  } catch (error) {
    expect(error).toBeInstanceOf(MessageValidationError)
    expect(error).toMatchObject({ category: 'message', code })
  }
}

const fixedCodecs = [
  [loginRequestCodec, 'loginRequest'],
  [loginResponseCodec, 'loginResponse'],
  [heartbeatRequestCodec, 'heartbeatRequest'],
  [heartbeatResponseCodec, 'heartbeatResponse'],
  [billingModelVerifyRequestCodec, 'billingModelVerifyRequest'],
  [billingModelVerifyResponseCodec, 'billingModelVerifyResponse'],
  [billingModelRequestCodec, 'billingModelRequest'],
  [billingModelResponseCodec, 'billingModelResponse'],
] as const

describe('registration and heartbeat messages', () => {
  it('decodes and re-encodes the exact login request body', () => {
    const decoded = loginRequestCodec.decode(body('loginRequest'))

    expect(decoded).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      pileType: 0,
      gunCount: 2,
      protocolVersion: 0x10,
      programVersion: 'YKC-01',
      networkType: 0,
      sim: '89860012345678901234',
      carrier: 0,
    })
    expect(loginRequestCodec.encode(decoded)).toEqual(body('loginRequest'))
  })

  it('decodes login, heartbeat, and verify response enums', () => {
    expect(loginResponseCodec.decode(body('loginResponse'))).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      result: 0,
    })
    expect(heartbeatRequestCodec.decode(body('heartbeatRequest'))).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      gunCode: SAMPLE_GUN_CODE,
      gunStatus: 0,
    })
    expect(heartbeatResponseCodec.decode(body('heartbeatResponse'))).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      gunCode: SAMPLE_GUN_CODE,
      response: 0,
    })
    expect(
      billingModelVerifyRequestCodec.decode(body('billingModelVerifyRequest')),
    ).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      modelCode: SAMPLE_MODEL_CODE,
    })
    expect(
      billingModelVerifyResponseCodec.decode(
        body('billingModelVerifyResponse'),
      ),
    ).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      modelCode: SAMPLE_MODEL_CODE,
      result: 0,
    })
    expect(
      billingModelRequestCodec.decode(body('billingModelRequest')),
    ).toEqual({
      pileCode: SAMPLE_PILE_CODE,
    })
  })

  it.each(fixedCodecs)(
    'rejects short and extra bodies for type %#',
    (codec, name) => {
      const valid = body(name)

      expectMessageError(
        () => codec.decode(valid.subarray(0, -1)),
        'INVALID_BODY_LENGTH',
      )
      expectMessageError(
        () => codec.decode(Buffer.concat([valid, Buffer.from([0])])),
        'INVALID_BODY_LENGTH',
      )
    },
  )

  it('rejects invalid BCD fields and enum values without normalization', () => {
    const invalidPile = body('loginResponse')
    invalidPile[0] = 0xfa
    expectMessageError(
      () => loginResponseCodec.decode(invalidPile),
      'INVALID_FIELD',
    )

    const invalidGun = body('heartbeatRequest')
    invalidGun[7] = 0x1a
    expectMessageError(
      () => heartbeatRequestCodec.decode(invalidGun),
      'INVALID_FIELD',
    )

    for (const [codec, sample, offset, invalid] of [
      [loginRequestCodec, 'loginRequest', 7, 2],
      [loginRequestCodec, 'loginRequest', 18, 4],
      [loginRequestCodec, 'loginRequest', 29, 1],
      [loginResponseCodec, 'loginResponse', 7, 2],
      [heartbeatRequestCodec, 'heartbeatRequest', 8, 2],
      [heartbeatResponseCodec, 'heartbeatResponse', 8, 1],
      [billingModelVerifyResponseCodec, 'billingModelVerifyResponse', 9, 2],
    ] as const) {
      const invalidBody = body(sample)
      invalidBody[offset] = invalid
      expectMessageError(() => codec.decode(invalidBody), 'INVALID_FIELD')
    }
  })

  it('rejects malformed ASCII padding and invalid encode fields', () => {
    const malformed = body('loginRequest')
    malformed[12] = 0
    malformed[13] = 0x41
    expectMessageError(
      () => loginRequestCodec.decode(malformed),
      'INVALID_FIELD',
    )

    const valid = loginRequestCodec.decode(body('loginRequest'))
    expectMessageError(
      () => loginRequestCodec.encode({ ...valid, pileCode: '123' }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () => loginRequestCodec.encode({ ...valid, sim: '1234' }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () => loginRequestCodec.encode({ ...valid, gunCount: 256 }),
      'INVALID_FIELD',
    )
  })
})

describe('billing model messages', () => {
  it('preserves distinct bigint rates in wire order and all 48 periods', () => {
    const decoded = billingModelResponseCodec.decode(
      body('billingModelResponse'),
    )

    expect(decoded).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      modelCode: SAMPLE_MODEL_CODE,
      ...DISTINCT_RATES,
      lossPercent: 5,
      periods: MIXED_PERIODS,
    })
    expect(billingModelResponseCodec.encode(decoded)).toEqual(
      body('billingModelResponse'),
    )
  })

  it('rejects rates outside uint32 and malformed period arrays', () => {
    const valid = billingModelResponseCodec.decode(body('billingModelResponse'))

    expectMessageError(
      () =>
        billingModelResponseCodec.encode({
          ...valid,
          sharpElectricityRate: -1n,
        }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () =>
        billingModelResponseCodec.encode({
          ...valid,
          valleyServiceRate: 0x1_0000_0000n,
        }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () =>
        billingModelResponseCodec.encode({
          ...valid,
          periods: valid.periods.slice(1),
        }),
      'INVALID_FIELD',
    )
    const periods = Array(48).fill(0)
    periods[31] = 4
    expectMessageError(
      () => billingModelResponseCodec.encode({ ...valid, periods }),
      'INVALID_FIELD',
    )
  })

  it('rejects an invalid period byte on decode', () => {
    const malformed = body('billingModelResponse')
    malformed[89] = 4

    expectMessageError(
      () => billingModelResponseCodec.decode(malformed),
      'INVALID_FIELD',
    )
  })
})

describe('exact protocol sample frames', () => {
  it.each(fixedCodecs)(
    'decodes and exactly re-encodes the type %# sample frame',
    (codec, name) => {
      const wire = Buffer.from(EXACT_SAMPLE_FRAMES[name], 'hex')
      const frame = decodeFrame(wire)
      const roundTripCodec = codec as MessageCodec<unknown>

      expect(frame.type).toBe(codec.type)
      expect(roundTripCodec.encode(roundTripCodec.decode(frame.body))).toEqual(
        frame.body,
      )
      expect(encodeFrame(frame)).toEqual(wire)
    },
  )
})
