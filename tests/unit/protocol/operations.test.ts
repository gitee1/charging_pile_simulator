import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { decodeFrame, encodeFrame } from '../../../src/core/protocol/frame'
import {
  codecMap,
  createGunCode,
  createLogicalCard,
  createPileCode,
  encodeOperationResponseFrame,
  MessageValidationError,
  MessageType,
  pileStartRequestCodec,
  platformStartResponseCodec,
  remoteStartRequestCodec,
  remoteStartResponseCodec,
  remoteStopRequestCodec,
  remoteStopResponseCodec,
  type MessageCodec,
} from '../../../src/core/protocol/messages'

const PILE = createPileCode('55031412782305')
const GUN = createGunCode('01')
const LOGICAL_CARD = createLogicalCard('0000001000000573')
const PHYSICAL_CARD = Buffer.from('00000000d14b0a54', 'hex')
const VIN = 'LDC123456789ABCDE'

const BODY = {
  pileStartRequest: Buffer.from(
    '5503141278230501030000000000d14b0a54000000000000000000000000000000004c44433132333435363738394142434445',
    'hex',
  ),
  platformStartResponse: Buffer.from(
    '5503141278230501201806191444468055031412782305010000001000000573a0860100010b',
    'hex',
  ),
  remoteStartRequest: Buffer.from(
    '550314127823050120180619144446805503141278230501000000100000057300000000d14b0a54a0860100',
    'hex',
  ),
  remoteStartResponse: Buffer.from(
    '5503141278230501201806191444468055031412782305010100',
    'hex',
  ),
  remoteStopRequest: Buffer.from('5503141278230501', 'hex'),
  remoteStopResponse: Buffer.from('55031412782305010100', 'hex'),
} as const

const ZERO_VIN_PILE_START_BODY = Buffer.from(
  '5503141278230501010000000000d14b0a54000000000000000000000000000000000000000000000000000000000000000000',
  'hex',
)

const FULL_FRAME = {
  pileStartRequest: Buffer.from(
    '6837238100315503141278230501030000000000d14b0a54000000000000000000000000000000004c444331323334353637383941424344450713',
    'hex',
  ),
  platformStartResponse: Buffer.from(
    '682a238100325503141278230501201806191444468055031412782305010000001000000573a0860100010b6f0c',
    'hex',
  ),
  remoteStartResponse: Buffer.from(
    '681e238100335503141278230501201806191444468055031412782305010100e397',
    'hex',
  ),
  remoteStartRequest: Buffer.from(
    '683023810034550314127823050120180619144446805503141278230501000000100000057300000000d14b0a54a0860100a634',
    'hex',
  ),
  remoteStopResponse: Buffer.from(
    '680e23810035550314127823050101003012',
    'hex',
  ),
  remoteStopRequest: Buffer.from('680c23810036550314127823050155c8', 'hex'),
} as const

function expectFieldError(
  action: () => unknown,
  field: string,
  actual?: unknown,
): void {
  try {
    action()
    throw new Error('Expected message validation to fail')
  } catch (error) {
    expect(error).toBeInstanceOf(MessageValidationError)
    expect(error).toMatchObject({
      code: 'INVALID_FIELD',
      field,
      ...(actual === undefined ? {} : { actual }),
    })
  }
}

describe('charging start operation codecs', () => {
  it('decodes the type 0x31 forward-wire VIN into human order', () => {
    const decoded = pileStartRequestCodec.decode(BODY.pileStartRequest)

    expect(decoded).toEqual({
      pileCode: PILE,
      gunCode: GUN,
      startMethod: 3,
      passwordRequired: 0,
      physicalCard: PHYSICAL_CARD,
      passwordMd5: Buffer.alloc(16),
      vin: VIN,
    })
    expect(pileStartRequestCodec.encode(decoded)).toEqual(BODY.pileStartRequest)
  })

  it('round-trips the PDF all-zero type 0x31 VIN as an empty domain VIN', () => {
    const decoded = pileStartRequestCodec.decode(ZERO_VIN_PILE_START_BODY)

    expect(decoded.vin).toBe('')
    expect(pileStartRequestCodec.encode(decoded)).toEqual(
      ZERO_VIN_PILE_START_BODY,
    )
    expect(
      pileStartRequestCodec
        .encode({
          ...pileStartRequestCodec.decode(BODY.pileStartRequest),
          vin: '',
        })
        .subarray(34, 51),
    ).toEqual(Buffer.alloc(17))
  })

  it('keeps logical BCD cards distinct from owned physical binary cards', () => {
    const platformWire = Buffer.from(BODY.platformStartResponse)
    const remoteWire = Buffer.from(BODY.remoteStartRequest)
    const platform = platformStartResponseCodec.decode(platformWire)
    const remote = remoteStartRequestCodec.decode(remoteWire)

    platformWire.fill(0)
    remoteWire.fill(0)
    expect(platform.logicalCard).toBe(LOGICAL_CARD)
    expect(remote.logicalCard).toBe(LOGICAL_CARD)
    expect(remote.physicalCard).toEqual(PHYSICAL_CARD)
    expect(remote.physicalCard).not.toBe(PHYSICAL_CARD)
    expect(remote.balance).toBe(100_000n)
    expect(platform.balance).toBe(100_000n)
  })

  it.each([{ result: 0 }, { result: 1 }] as const)(
    'round-trips platform authorization result $result',
    ({ result }) => {
      const decoded = platformStartResponseCodec.decode(
        BODY.platformStartResponse,
      )
      expect(
        platformStartResponseCodec.decode(
          platformStartResponseCodec.encode({ ...decoded, result }),
        ).result,
      ).toBe(result)
    },
  )

  it.each([
    { reason: 0 },
    { reason: 1 },
    { reason: 2 },
    { reason: 3 },
    { reason: 4 },
    { reason: 5 },
    { reason: 6 },
    { reason: 7 },
    { reason: 8 },
    { reason: 9 },
    { reason: 10 },
    { reason: 11 },
  ] as const)(
    'round-trips platform authorization failure reason $reason',
    ({ reason: failureReason }) => {
      const decoded = platformStartResponseCodec.decode(
        BODY.platformStartResponse,
      )
      expect(
        platformStartResponseCodec.decode(
          platformStartResponseCodec.encode({ ...decoded, failureReason }),
        ).failureReason,
      ).toBe(failureReason)
    },
  )

  it('accepts the live successful 0x32 response with failure reason 00', () => {
    const frame = decodeFrame(Buffer.from(
      '682a410000328223260604795401260730110050152182232606047954010000000017271213204e000001006e8e',
      'hex',
    ))

    expect(platformStartResponseCodec.decode(frame.body)).toMatchObject({
      transactionId: Buffer.from('82232606047954012607301100501521', 'hex'),
      pileCode: '82232606047954',
      gunCode: '01',
      logicalCard: '0000000017271213',
      balance: 20_000n,
      result: 1,
      failureReason: 0,
    })
  })

  it.each([{ result: 0 }, { result: 1 }] as const)(
    'round-trips remote start result $result',
    ({ result }) => {
      const decoded = remoteStartResponseCodec.decode(BODY.remoteStartResponse)
      expect(
        remoteStartResponseCodec.decode(
          remoteStartResponseCodec.encode({ ...decoded, result }),
        ).result,
      ).toBe(result)
    },
  )

  it.each([
    { failureReason: 0 },
    { failureReason: 1 },
    { failureReason: 2 },
    { failureReason: 3 },
    { failureReason: 4 },
    { failureReason: 5 },
  ] as const)(
    'round-trips remote start failure reason $failureReason',
    ({ failureReason }) => {
      const decoded = remoteStartResponseCodec.decode(BODY.remoteStartResponse)
      expect(
        remoteStartResponseCodec.decode(
          remoteStartResponseCodec.encode({ ...decoded, failureReason }),
        ).failureReason,
      ).toBe(failureReason)
    },
  )

  it('round-trips protocol-defined all-zero logical and physical cards', () => {
    const decoded = remoteStartRequestCodec.decode(BODY.remoteStartRequest)
    const message = {
      ...decoded,
      logicalCard: createLogicalCard('0000000000000000'),
      physicalCard: Buffer.alloc(8),
    }

    expect(
      remoteStartRequestCodec.decode(remoteStartRequestCodec.encode(message)),
    ).toMatchObject({
      logicalCard: '0000000000000000',
      physicalCard: Buffer.alloc(8),
    })
  })
})

describe('charging stop operation codecs', () => {
  it('decodes and encodes the exact 0x36 remote stop body', () => {
    expect(remoteStopRequestCodec.decode(BODY.remoteStopRequest)).toEqual({
      pileCode: PILE,
      gunCode: GUN,
    })
    expect(
      remoteStopRequestCodec.encode({ pileCode: PILE, gunCode: GUN }),
    ).toEqual(BODY.remoteStopRequest)
  })

  it.each([{ result: 0 }, { result: 1 }] as const)(
    'round-trips remote stop result $result',
    ({ result }) => {
      const decoded = remoteStopResponseCodec.decode(BODY.remoteStopResponse)
      expect(
        remoteStopResponseCodec.decode(
          remoteStopResponseCodec.encode({ ...decoded, result }),
        ).result,
      ).toBe(result)
    },
  )

  it.each([
    { failureReason: 0 },
    { failureReason: 1 },
    { failureReason: 2 },
    { failureReason: 3 },
  ] as const)(
    'round-trips remote stop failure reason $failureReason',
    ({ failureReason }) => {
      const decoded = remoteStopResponseCodec.decode(BODY.remoteStopResponse)
      expect(
        remoteStopResponseCodec.decode(
          remoteStopResponseCodec.encode({ ...decoded, failureReason }),
        ).failureReason,
      ).toBe(failureReason)
    },
  )

  it.each([
    {
      title: '0x34 to 0x33',
      requestWire: FULL_FRAME.remoteStartRequest,
      responseWire: FULL_FRAME.remoteStartResponse,
      response: remoteStartResponseCodec.decode(BODY.remoteStartResponse),
      responseType: 0x33,
      responseBody: BODY.remoteStartResponse,
    },
    {
      title: '0x36 to 0x35',
      requestWire: FULL_FRAME.remoteStopRequest,
      responseWire: FULL_FRAME.remoteStopResponse,
      response: remoteStopResponseCodec.decode(BODY.remoteStopResponse),
      responseType: 0x35,
      responseBody: BODY.remoteStopResponse,
    },
  ] as const)(
    'production response helper reuses the active sequence for $title',
    ({ requestWire, responseWire, response, responseType, responseBody }) => {
      const encoded = encodeOperationResponseFrame(
        decodeFrame(requestWire),
        response,
      )
      const decoded = decodeFrame(encoded)

      expect(encoded).toEqual(responseWire)
      expect(decoded).toMatchObject({
        sequence: 0x8123,
        type: responseType,
        body: responseBody,
      })
    },
  )

  it('rejects mismatched operation responses with structured context', () => {
    const stopResponse = remoteStopResponseCodec.decode(BODY.remoteStopResponse)
    expectFieldError(
      () =>
        encodeOperationResponseFrame(
          decodeFrame(FULL_FRAME.remoteStartRequest),
          stopResponse,
        ),
      'response',
      stopResponse,
    )

    expectFieldError(
      () =>
        encodeOperationResponseFrame(
          decodeFrame(FULL_FRAME.pileStartRequest),
          stopResponse,
        ),
      'request.type',
      0x31,
    )

    const encryptedRequest = {
      ...decodeFrame(FULL_FRAME.remoteStartRequest),
      encryption: 1 as 0,
    }
    expectFieldError(
      () => encodeOperationResponseFrame(encryptedRequest, stopResponse),
      'request.encryption',
      1,
    )
  })
})

describe('operation validation and registry dispatch', () => {
  it.each([
    {
      title: '0x31 pile start request',
      type: 0x31,
      codec: pileStartRequestCodec as MessageCodec<unknown>,
      body: BODY.pileStartRequest,
      bodyLength: 51,
      dataLength: 55,
      expected: {
        pileCode: PILE,
        gunCode: GUN,
        startMethod: 3,
        passwordRequired: 0,
        physicalCard: PHYSICAL_CARD,
        passwordMd5: Buffer.alloc(16),
        vin: VIN,
      },
      wire: FULL_FRAME.pileStartRequest,
    },
    {
      title: '0x32 platform start response',
      type: 0x32,
      codec: platformStartResponseCodec as MessageCodec<unknown>,
      body: BODY.platformStartResponse,
      bodyLength: 38,
      dataLength: 42,
      expected: {
        transactionId: Buffer.from('55031412782305012018061914444680', 'hex'),
        pileCode: PILE,
        gunCode: GUN,
        logicalCard: LOGICAL_CARD,
        balance: 100_000n,
        result: 1,
        failureReason: 11,
      },
      wire: FULL_FRAME.platformStartResponse,
    },
    {
      title: '0x33 remote start response',
      type: 0x33,
      codec: remoteStartResponseCodec as MessageCodec<unknown>,
      body: BODY.remoteStartResponse,
      bodyLength: 26,
      dataLength: 30,
      expected: {
        transactionId: Buffer.from('55031412782305012018061914444680', 'hex'),
        pileCode: PILE,
        gunCode: GUN,
        result: 1,
        failureReason: 0,
      },
      wire: FULL_FRAME.remoteStartResponse,
    },
    {
      title: '0x34 remote start request',
      type: 0x34,
      codec: remoteStartRequestCodec as MessageCodec<unknown>,
      body: BODY.remoteStartRequest,
      bodyLength: 44,
      dataLength: 48,
      expected: {
        transactionId: Buffer.from('55031412782305012018061914444680', 'hex'),
        pileCode: PILE,
        gunCode: GUN,
        logicalCard: LOGICAL_CARD,
        physicalCard: PHYSICAL_CARD,
        balance: 100_000n,
      },
      wire: FULL_FRAME.remoteStartRequest,
    },
    {
      title: '0x35 remote stop response',
      type: 0x35,
      codec: remoteStopResponseCodec as MessageCodec<unknown>,
      body: BODY.remoteStopResponse,
      bodyLength: 10,
      dataLength: 14,
      expected: {
        pileCode: PILE,
        gunCode: GUN,
        result: 1,
        failureReason: 0,
      },
      wire: FULL_FRAME.remoteStopResponse,
    },
    {
      title: '0x36 remote stop request',
      type: 0x36,
      codec: remoteStopRequestCodec as MessageCodec<unknown>,
      body: BODY.remoteStopRequest,
      bodyLength: 8,
      dataLength: 12,
      expected: { pileCode: PILE, gunCode: GUN },
      wire: FULL_FRAME.remoteStopRequest,
    },
  ])(
    'accepts the independent $title literal body and frame metadata',
    ({ type, codec, body, bodyLength, dataLength, expected, wire }) => {
      const mutableBody = Buffer.from(body)
      const decoded = codec.decode(mutableBody)
      mutableBody.fill(0)

      expect(body).toHaveLength(bodyLength)
      expect(decoded).toEqual(expected)
      expect(codec.encode(decoded)).toEqual(body)

      const frame = decodeFrame(wire)
      expect(wire[1]).toBe(dataLength)
      expect(frame).toMatchObject({
        sequence: 0x8123,
        type,
        body,
      })
      expect(codec.decode(frame.body)).toEqual(expected)
      expect(encodeFrame(frame)).toEqual(wire)
    },
  )

  it.each([
    { type: '0x31', codec: pileStartRequestCodec, length: 51 },
    { type: '0x32', codec: platformStartResponseCodec, length: 38 },
    { type: '0x33', codec: remoteStartResponseCodec, length: 26 },
    { type: '0x34', codec: remoteStartRequestCodec, length: 44 },
    { type: '0x35', codec: remoteStopResponseCodec, length: 10 },
    { type: '0x36', codec: remoteStopRequestCodec, length: 8 },
  ] as const)(
    'rejects short and extra operation bodies for type $type at length $length',
    ({ codec, length }) => {
      expect(() => codec.decode(Buffer.alloc(length - 1))).toThrowError(
        MessageValidationError,
      )
      expect(() => codec.decode(Buffer.alloc(length + 1))).toThrowError(
        MessageValidationError,
      )
    },
  )

  it('rejects invalid transaction ID BCD with structured context', () => {
    const malformed = Buffer.from(BODY.remoteStartRequest)
    malformed[0] = 0xfa
    expectFieldError(
      () => remoteStartRequestCodec.decode(malformed),
      'transactionId',
      malformed.subarray(0, 16),
    )
  })

  it('rejects invalid forward VIN ASCII with structured context', () => {
    const malformed = Buffer.from(BODY.pileStartRequest)
    malformed[50] = 0x1f
    expectFieldError(
      () => pileStartRequestCodec.decode(malformed),
      'vin',
      malformed.subarray(34, 51),
    )
  })

  it('rejects a mixed NUL/ASCII forward VIN with exact wire context', () => {
    const malformed = Buffer.from(BODY.pileStartRequest)
    malformed[42] = 0
    expectFieldError(
      () => pileStartRequestCodec.decode(malformed),
      'vin',
      malformed.subarray(34, 51),
    )
  })

  it('rejects malformed logical cards and physical-card lengths', () => {
    const malformed = Buffer.from(BODY.remoteStartRequest)
    malformed[24] = 0xfa
    expectFieldError(
      () => remoteStartRequestCodec.decode(malformed),
      'logicalCard',
      malformed.subarray(24, 32),
    )

    const valid = remoteStartRequestCodec.decode(BODY.remoteStartRequest)
    expectFieldError(
      () =>
        remoteStartRequestCodec.encode({
          ...valid,
          physicalCard: Buffer.alloc(7),
        }),
      'physicalCard',
      Buffer.alloc(7),
    )
  })

  it('reports the exact out-of-range balance on encode', () => {
    const decoded = remoteStartRequestCodec.decode(BODY.remoteStartRequest)
    expectFieldError(
      () =>
        remoteStartRequestCodec.encode({
          ...decoded,
          balance: 0x1_0000_0000n,
        }),
      'balance',
      0x1_0000_0000n,
    )
  })

  it('preserves primitive ASCII and uint causes in validation errors', () => {
    const badVin = Buffer.from(BODY.pileStartRequest)
    badVin[50] = 0x1f
    try {
      pileStartRequestCodec.decode(badVin)
      throw new Error('Expected message validation to fail')
    } catch (error) {
      expect(error).toBeInstanceOf(MessageValidationError)
      expect((error as MessageValidationError).cause).toBeInstanceOf(TypeError)
      expect((error as MessageValidationError).cause).toMatchObject({
        message: 'ASCII buffer contains invalid data or padding',
      })
    }

    const decoded = remoteStartRequestCodec.decode(BODY.remoteStartRequest)
    try {
      remoteStartRequestCodec.encode({
        ...decoded,
        balance: 0x1_0000_0000n,
      })
      throw new Error('Expected message validation to fail')
    } catch (error) {
      expect(error).toBeInstanceOf(MessageValidationError)
      expect((error as MessageValidationError).cause).toBeInstanceOf(RangeError)
      expect((error as MessageValidationError).cause).toMatchObject({
        message: 'Value does not fit in 4 bytes',
      })
    }
  })

  it('rejects invalid result and failure enums with the actual value', () => {
    const badStart = Buffer.from(BODY.remoteStartResponse)
    badStart[24] = 2
    expectFieldError(
      () => remoteStartResponseCodec.decode(badStart),
      'result',
      2,
    )

    const badStop = Buffer.from(BODY.remoteStopResponse)
    badStop[9] = 4
    expectFieldError(
      () => remoteStopResponseCodec.decode(badStop),
      'failureReason',
      4,
    )
  })

  it('registers all six operation codecs', () => {
    expect(codecMap[MessageType.PILE_START_REQUEST]).toBe(pileStartRequestCodec)
    expect(codecMap[MessageType.PLATFORM_START_RESPONSE]).toBe(
      platformStartResponseCodec,
    )
    expect(codecMap[MessageType.REMOTE_START_RESPONSE]).toBe(
      remoteStartResponseCodec,
    )
    expect(codecMap[MessageType.REMOTE_START_REQUEST]).toBe(
      remoteStartRequestCodec,
    )
    expect(codecMap[MessageType.REMOTE_STOP_RESPONSE]).toBe(
      remoteStopResponseCodec,
    )
    expect(codecMap[MessageType.REMOTE_STOP_REQUEST]).toBe(
      remoteStopRequestCodec,
    )
  })
})
