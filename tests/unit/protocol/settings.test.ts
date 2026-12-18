import { describe, expect, it } from 'vitest'

import { decodeFrame, encodeFrame } from '../../../src/core/protocol/frame'
import {
  billingModelResponseCodec,
  billingModelSettingCodec,
  billingModelSettingResponseCodec,
  codecMap,
  createGunCode,
  createModelCode,
  createPileCode,
  decodeMessage,
  MessageValidationError,
  MessageType,
  pileBalanceResponseCodec,
  platformBalanceUpdateCodec,
  qrCodeResponseCodec,
  qrCodeSettingCodec,
  timeSettingCodec,
  timeResponseCodec,
  workResponseCodec,
  workSettingCodec,
  type MessageErrorCode,
  type MessageCodec,
  type MessageTypeValue,
} from '../../../src/core/protocol/messages'
import {
  DISTINCT_RATES,
  EXACT_SAMPLE_FRAMES,
  MIXED_PERIODS,
  PROTOCOL_SAMPLES,
  SAMPLE_GUN_CODE as RAW_SAMPLE_GUN_CODE,
  SAMPLE_MODEL_CODE as RAW_SAMPLE_MODEL_CODE,
  SAMPLE_PILE_CODE as RAW_SAMPLE_PILE_CODE,
} from '../../fixtures/protocol-samples'

const SAMPLE_PILE_CODE = createPileCode(RAW_SAMPLE_PILE_CODE)
const SAMPLE_GUN_CODE = createGunCode(RAW_SAMPLE_GUN_CODE)
const SAMPLE_MODEL_CODE = createModelCode(RAW_SAMPLE_MODEL_CODE)

// Sanitized Weipai Cloud extension vectors; these frames are not in the V1.6 PDF.
const QR_PREFIX = 'https://qr.example.test/?no='
const QR_SAMPLES = [
  { type: 0xf0, bodyHex: `${SAMPLE_PILE_CODE}001c68747470733a2f2f71722e6578616d706c652e746573742f3f6e6f3d` },
  { type: 0xf1, bodyHex: `${SAMPLE_PILE_CODE}00` },
] as const

const exhaustiveRegistry: Record<MessageTypeValue, unknown> = codecMap
void exhaustiveRegistry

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

describe('balance messages', () => {
  const physicalCard = Buffer.from('0123456789abcdef', 'hex')

  it('round-trips balance as raw bigint cents and owns physical-card buffers', () => {
    const inputCard = Buffer.from(physicalCard)
    const encoded = platformBalanceUpdateCodec.encode({
      pileCode: SAMPLE_PILE_CODE,
      gunCode: SAMPLE_GUN_CODE,
      physicalCard: inputCard,
      balance: 4_000_000_001n,
    })
    inputCard.fill(0)
    const decoded = platformBalanceUpdateCodec.decode(encoded)
    encoded.fill(0)

    expect(decoded).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      gunCode: SAMPLE_GUN_CODE,
      physicalCard,
      balance: 4_000_000_001n,
    })
    expect(decoded.physicalCard).not.toBe(inputCard)
  })

  it('round-trips pile balance result enums', () => {
    const message = {
      pileCode: SAMPLE_PILE_CODE,
      physicalCard,
      result: 2 as const,
    }

    expect(
      pileBalanceResponseCodec.decode(pileBalanceResponseCodec.encode(message)),
    ).toEqual(message)
  })

  it('decodes every field from the fixed 0x41 and 0x42 full-frame samples', () => {
    const pileFrame = decodeFrame(
      Buffer.from(EXACT_SAMPLE_FRAMES.pileBalanceResponse, 'hex'),
    )
    const pileResponse = pileBalanceResponseCodec.decode(pileFrame.body)
    expect(pileResponse.pileCode).toBe(SAMPLE_PILE_CODE)
    expect(pileResponse.physicalCard).toEqual(
      Buffer.from('0123456789abcdef', 'hex'),
    )
    expect(pileResponse.result).toBe(2)

    const platformFrame = decodeFrame(
      Buffer.from(EXACT_SAMPLE_FRAMES.platformBalanceUpdate, 'hex'),
    )
    const platformUpdate = platformBalanceUpdateCodec.decode(platformFrame.body)
    expect(platformUpdate.pileCode).toBe(SAMPLE_PILE_CODE)
    expect(platformUpdate.gunCode).toBe(SAMPLE_GUN_CODE)
    expect(platformUpdate.physicalCard).toEqual(
      Buffer.from('0123456789abcdef', 'hex'),
    )
    expect(platformUpdate.balance).toBe(4_000_000_001n)
  })

  it('rejects invalid card length, balance bounds, result enum, and body lengths', () => {
    expectMessageError(
      () =>
        platformBalanceUpdateCodec.encode({
          pileCode: SAMPLE_PILE_CODE,
          gunCode: SAMPLE_GUN_CODE,
          physicalCard: Buffer.alloc(7),
          balance: 0n,
        }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () =>
        platformBalanceUpdateCodec.encode({
          pileCode: SAMPLE_PILE_CODE,
          gunCode: SAMPLE_GUN_CODE,
          physicalCard,
          balance: 0x1_0000_0000n,
        }),
      'INVALID_FIELD',
    )
    const invalidResult = pileBalanceResponseCodec.encode({
      pileCode: SAMPLE_PILE_CODE,
      physicalCard,
      result: 0,
    })
    invalidResult[15] = 3
    expectMessageError(
      () => pileBalanceResponseCodec.decode(invalidResult),
      'INVALID_FIELD',
    )

    for (const [codec, length] of [
      [platformBalanceUpdateCodec, 20],
      [pileBalanceResponseCodec, 16],
    ] as const) {
      expectMessageError(
        () => codec.decode(Buffer.alloc(length - 1)),
        'INVALID_BODY_LENGTH',
      )
      expectMessageError(
        () => codec.decode(Buffer.alloc(length + 1)),
        'INVALID_BODY_LENGTH',
      )
    }
  })
})

describe('work, time, and model settings', () => {
  it('decodes every field from the fixed 0x51 full-frame sample', () => {
    const frame = decodeFrame(
      Buffer.from(EXACT_SAMPLE_FRAMES.workResponse, 'hex'),
    )
    const response = workResponseCodec.decode(frame.body)

    expect(response.pileCode).toBe(SAMPLE_PILE_CODE)
    expect(response.result).toBe(1)
  })

  it.each([30, 100])('accepts power boundary %i', (powerPercent) => {
    const encoded = workSettingCodec.encode({
      pileCode: SAMPLE_PILE_CODE,
      permission: 0,
      powerPercent,
    })

    expect(workSettingCodec.decode(encoded).powerPercent).toBe(powerPercent)
  })

  it.each([29, 101])(
    'rejects power outside the accepted range: %i',
    (powerPercent) => {
      expectMessageError(
        () =>
          workSettingCodec.encode({
            pileCode: SAMPLE_PILE_CODE,
            permission: 0,
            powerPercent,
          }),
        'INVALID_FIELD',
      )

      const malformed = body('workSetting')
      malformed[8] = powerPercent
      expectMessageError(
        () => workSettingCodec.decode(malformed),
        'INVALID_FIELD',
      )
    },
  )

  it('rejects invalid permission and work response enums', () => {
    const permission = body('workSetting')
    permission[7] = 2
    expectMessageError(
      () => workSettingCodec.decode(permission),
      'INVALID_FIELD',
    )

    const response = workResponseCodec.encode({
      pileCode: SAMPLE_PILE_CODE,
      result: 1,
    })
    response[7] = 2
    expectMessageError(
      () => workResponseCodec.decode(response),
      'INVALID_FIELD',
    )
  })

  it('round-trips CP56Time2a and rejects malformed time', () => {
    const decoded = timeSettingCodec.decode(body('timeSetting'))

    expect(decoded.pileCode).toBe(SAMPLE_PILE_CODE)
    expect(decoded.time.getTime()).toBe(
      new Date(2020, 2, 16, 17, 14, 47).getTime(),
    )
    expect(timeSettingCodec.encode(decoded)).toEqual(body('timeSetting'))

    const malformed = body('timeSetting')
    malformed[9] = 60
    expectMessageError(
      () => timeSettingCodec.decode(malformed),
      'INVALID_FIELD',
    )
    expectMessageError(
      () =>
        timeSettingCodec.encode({
          pileCode: SAMPLE_PILE_CODE,
          time: new Date(Number.NaN),
        }),
      'INVALID_FIELD',
    )
  })

  it('uses the same timestamp schema for the type 0x55 response', () => {
    const decoded = timeResponseCodec.decode(body('timeResponse'))

    expect(timeResponseCodec.encode(decoded)).toEqual(body('timeResponse'))
    expect(decoded.time.getTime()).toBe(
      new Date(2020, 2, 16, 17, 14, 47).getTime(),
    )
  })

  it('shares the model body schema and ordering with type 0x0a', () => {
    const decoded = billingModelSettingCodec.decode(body('billingModelSetting'))

    expect(decoded).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      modelCode: SAMPLE_MODEL_CODE,
      ...DISTINCT_RATES,
      lossPercent: 5,
      periods: MIXED_PERIODS,
    })
    expect(billingModelSettingCodec.encode(decoded)).toEqual(
      body('billingModelSetting'),
    )
    expect(billingModelSettingCodec.encode(decoded)).toEqual(
      billingModelResponseCodec.encode(decoded),
    )
  })

  it('decodes every model field directly from the fixed 0x58 full-frame vector', () => {
    const frame = decodeFrame(
      Buffer.from(EXACT_SAMPLE_FRAMES.billingModelSetting, 'hex'),
    )
    const decoded = billingModelSettingCodec.decode(frame.body)

    expect(decoded.modelCode).toBe(SAMPLE_MODEL_CODE)
    expect({
      sharpElectricityRate: decoded.sharpElectricityRate,
      sharpServiceRate: decoded.sharpServiceRate,
      peakElectricityRate: decoded.peakElectricityRate,
      peakServiceRate: decoded.peakServiceRate,
      flatElectricityRate: decoded.flatElectricityRate,
      flatServiceRate: decoded.flatServiceRate,
      valleyElectricityRate: decoded.valleyElectricityRate,
      valleyServiceRate: decoded.valleyServiceRate,
    }).toEqual(DISTINCT_RATES)
    expect(decoded.lossPercent).toBe(5)
    expect(decoded.periods).toEqual(MIXED_PERIODS)
  })

  it('round-trips the model setting response result', () => {
    expect(
      billingModelSettingResponseCodec.decode(
        body('billingModelSettingResponse'),
      ),
    ).toEqual({
      pileCode: SAMPLE_PILE_CODE,
      result: 1,
    })
  })

  it.each([
    [workSettingCodec, 9],
    [workResponseCodec, 8],
    [timeSettingCodec, 14],
    [timeResponseCodec, 14],
    [billingModelSettingCodec, 90],
    [billingModelSettingResponseCodec, 8],
  ] as const)(
    'rejects short and extra setting bodies for type %#',
    (codec, length) => {
      expectMessageError(
        () => codec.decode(Buffer.alloc(length - 1)),
        'INVALID_BODY_LENGTH',
      )
      expectMessageError(
        () => codec.decode(Buffer.alloc(length + 1)),
        'INVALID_BODY_LENGTH',
      )
    },
  )

  it.each([
    [pileBalanceResponseCodec, 'pileBalanceResponse'],
    [platformBalanceUpdateCodec, 'platformBalanceUpdate'],
    [workSettingCodec, 'workSetting'],
    [workResponseCodec, 'workResponse'],
    [timeSettingCodec, 'timeSetting'],
    [timeResponseCodec, 'timeResponse'],
    [billingModelSettingCodec, 'billingModelSetting'],
    [billingModelSettingResponseCodec, 'billingModelSettingResponse'],
  ] as const)('exactly round-trips the type %# frame', (codec, name) => {
    const wire = Buffer.from(EXACT_SAMPLE_FRAMES[name], 'hex')
    const frame = decodeFrame(wire)
    const roundTripCodec = codec as MessageCodec<unknown>

    expect(frame.type).toBe(codec.type)
    expect(roundTripCodec.encode(roundTripCodec.decode(frame.body))).toEqual(
      frame.body,
    )
    expect(encodeFrame(frame)).toEqual(wire)
  })
})

describe('Weipai Cloud QR downlink extension', () => {
  it('round-trips the length-prefixed setting and the result (0 = success)', () => {
    const settingBody = Buffer.from(QR_SAMPLES[0].bodyHex, 'hex')
    const responseBody = Buffer.from(QR_SAMPLES[1].bodyHex, 'hex')
    const setting = { pileCode: SAMPLE_PILE_CODE, qrType: 0, prefix: QR_PREFIX } as const
    expect(qrCodeSettingCodec.decode(settingBody)).toEqual(setting)
    expect(qrCodeSettingCodec.encode(setting)).toEqual(settingBody)
    expect(qrCodeResponseCodec.decode(responseBody)).toEqual({ pileCode: SAMPLE_PILE_CODE, result: 0 })
    expect(qrCodeResponseCodec.encode({ pileCode: SAMPLE_PILE_CODE, result: 1 })).toEqual(Buffer.from(`${SAMPLE_PILE_CODE}01`, 'hex'))

    const perGun = { ...setting, qrType: 1, prefix: 'https://qr.example.test/充电/' } as const
    const encoded = qrCodeSettingCodec.encode(perGun)
    expect(encoded[8]).toBe(Buffer.byteLength(perGun.prefix))
    expect(qrCodeSettingCodec.decode(encoded)).toEqual(perGun)
  })

  it('rejects inconsistent length, unknown QR type, invalid text and oversize prefixes', () => {
    const body = Buffer.from(QR_SAMPLES[0].bodyHex, 'hex')
    expectMessageError(() => qrCodeSettingCodec.decode(body.subarray(0, 8)), 'INVALID_BODY_LENGTH')
    expectMessageError(() => qrCodeSettingCodec.decode(body.subarray(0, -1)), 'INVALID_BODY_LENGTH')
    expectMessageError(() => qrCodeSettingCodec.decode(Buffer.concat([body, Buffer.alloc(1)])), 'INVALID_BODY_LENGTH')
    body[7] = 2
    expectMessageError(() => qrCodeSettingCodec.decode(body), 'INVALID_FIELD')
    body[7] = 1
    body[9] = 0xff
    expectMessageError(() => qrCodeSettingCodec.decode(body), 'INVALID_FIELD')
    expectMessageError(() => qrCodeSettingCodec.encode({ pileCode: SAMPLE_PILE_CODE, qrType: 0, prefix: 'a'.repeat(188) }), 'INVALID_FIELD')
    expectMessageError(() => qrCodeResponseCodec.decode(Buffer.from(`${SAMPLE_PILE_CODE}02`, 'hex')), 'INVALID_FIELD')
  })
})

describe('message registry', () => {
  it('contains and dispatches every supported message type', () => {
    const supportedTypes = Object.values(MessageType).sort(
      (left, right) => left - right,
    )
    const registeredTypes = Object.keys(codecMap)
      .map(Number)
      .sort((left, right) => left - right)

    expect(registeredTypes).toEqual(supportedTypes)
    for (const type of supportedTypes) {
      const sample = [...Object.values(PROTOCOL_SAMPLES), ...QR_SAMPLES].find(
        (candidate) => candidate.type === type,
      )
      expect(sample).toBeDefined()
      if (sample === undefined) continue

      const sampleBody = Buffer.from(sample.bodyHex, 'hex')
      const codec = codecMap[type]
      const decoded = decodeMessage(type, sampleBody)
      expect(decoded.kind).toBe('known')
      expect(decoded.type).toBe(type)
      expect(codec.type).toBe(type)
      if (decoded.kind === 'known') {
        expect(decoded.message).toEqual(codec.decode(sampleBody))
      }
    }
  })

  it('dispatches supported types into a discriminated known result', () => {
    const decoded = decodeMessage(0x52, body('workSetting'))

    expect(decoded).toEqual({
      kind: 'known',
      type: 0x52,
      message: { pileCode: SAMPLE_PILE_CODE, permission: 0, powerPercent: 100 },
    })
  })

  it('returns an owned copy for unsupported types', () => {
    const input = Buffer.from('aabbcc', 'hex')
    const decoded = decodeMessage(0xee, input)
    input.fill(0)

    expect(decoded).toEqual({
      kind: 'unknown',
      type: 0xee,
      body: Buffer.from('aabbcc', 'hex'),
    })
    if (decoded.kind === 'unknown') {
      expect(decoded.body).not.toBe(input)
    }
  })

  it('rejects an invalid wire type instead of normalizing it', () => {
    expectMessageError(
      () => decodeMessage(256, Buffer.alloc(0)),
      'INVALID_FIELD',
    )
  })
})
