import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { encodeFrame } from '../../../src/core/protocol/frame'
import {
  createGunCode,
  createPileCode,
  MessageValidationError,
  transactionConfirmationCodec,
  transactionRecordCodec,
} from '../../../src/core/protocol/messages'

const TRANSACTION_ID = Buffer.from('55031412782305012018061910262392', 'hex')
const PILE = createPileCode('55031412782305')
const GUN = createGunCode('01')
const VIN = 'LDC123456789ABCDE'
const PHYSICAL_CARD = Buffer.from('00000000d14b0a54', 'hex')

const START_TIME = Buffer.from('98b70e11300314', 'hex')
const END_TIME = Buffer.from('40e20f12300314', 'hex')
const TRANSACTION_TIME = Buffer.from('00001013300314', 'hex')

const TRANSACTION_BODY = Buffer.concat([
  TRANSACTION_ID,
  Buffer.from('5503141278230501', 'hex'),
  START_TIME,
  END_TIME,
  Buffer.from('a1860100122700001327000014270000', 'hex'),
  Buffer.from('410d0300224e0000234e0000244e0000', 'hex'),
  Buffer.from('e1930400327500003375000034750000', 'hex'),
  Buffer.from('811a0600429c0000439c0000449c0000', 'hex'),
  Buffer.from('05040302010e0d0c0b0a', 'hex'),
  Buffer.from('55c3000056c3000057c30000', 'hex'),
  Buffer.from(VIN, 'ascii'),
  Buffer.from([0x05]),
  TRANSACTION_TIME,
  Buffer.from([0x45]),
  PHYSICAL_CARD,
])

const CONFIRMATION_BODY = Buffer.concat([TRANSACTION_ID, Buffer.from([0x01])])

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

describe('type 0x3b transaction record codec', () => {
  it('matches the PDF 0xa2 data length and exact 158-byte codec body', () => {
    expect(TRANSACTION_BODY).toHaveLength(158)
    const frame = encodeFrame({
      sequence: 0x0180,
      encryption: 0,
      type: 0x3b,
      body: TRANSACTION_BODY,
    })
    expect(frame[1]).toBe(0xa2)
    expect(frame).toHaveLength(166)
  })

  it('decodes every distinct tariff bucket in PDF sharp-peak-flat-valley order', () => {
    const decoded = transactionRecordCodec.decode(TRANSACTION_BODY)

    expect(decoded.sharp).toEqual({
      priceHundredThousandths: 100_001n,
      energyTenThousandths: 10_002n,
      lossEnergyTenThousandths: 10_003n,
      amountTenThousandths: 10_004n,
    })
    expect(decoded.peak).toEqual({
      priceHundredThousandths: 200_001n,
      energyTenThousandths: 20_002n,
      lossEnergyTenThousandths: 20_003n,
      amountTenThousandths: 20_004n,
    })
    expect(decoded.flat).toEqual({
      priceHundredThousandths: 300_001n,
      energyTenThousandths: 30_002n,
      lossEnergyTenThousandths: 30_003n,
      amountTenThousandths: 30_004n,
    })
    expect(decoded.valley).toEqual({
      priceHundredThousandths: 400_001n,
      energyTenThousandths: 40_002n,
      lossEnergyTenThousandths: 40_003n,
      amountTenThousandths: 40_004n,
    })
  })

  it('preserves five-byte meters, raw totals, transaction type, stop reason, cards and forward VIN', () => {
    const decoded = transactionRecordCodec.decode(TRANSACTION_BODY)

    expect(decoded).toMatchObject({
      pileCode: PILE,
      gunCode: GUN,
      meterStartTenThousandths: 0x01_0203_0405n,
      meterEndTenThousandths: 0x0a_0b0c_0d0en,
      totalEnergyTenThousandths: 50_005n,
      totalLossEnergyTenThousandths: 50_006n,
      totalAmountTenThousandths: 50_007n,
      vin: VIN,
      transactionType: 5,
      stopReason: 0x45,
    })
    expect(decoded.transactionId).toEqual(TRANSACTION_ID)
    expect(decoded.physicalCard).toEqual(PHYSICAL_CARD)
    expect(decoded.transactionId).not.toBe(TRANSACTION_ID)
    expect(decoded.physicalCard).not.toBe(PHYSICAL_CARD)
    expect(transactionRecordCodec.encode(decoded)).toEqual(TRANSACTION_BODY)
  })

  it.each([
    { transactionType: 1 },
    { transactionType: 2 },
    { transactionType: 4 },
    { transactionType: 5 },
  ] as const)(
    'round-trips transaction type $transactionType',
    ({ transactionType }) => {
      const decoded = transactionRecordCodec.decode(TRANSACTION_BODY)
      expect(
        transactionRecordCodec.decode(
          transactionRecordCodec.encode({ ...decoded, transactionType }),
        ).transactionType,
      ).toBe(transactionType)
    },
  )

  it.each([
    { stopReason: 0x00 },
    { stopReason: 0x40 },
    { stopReason: 0x46 },
    { stopReason: 0x58 },
    { stopReason: 0x65 },
    { stopReason: 0x78 },
    { stopReason: 0x8a },
    { stopReason: 0x90 },
  ] as const)(
    'accepts PDF-defined stop reason $stopReason',
    ({ stopReason }) => {
      const decoded = transactionRecordCodec.decode(TRANSACTION_BODY)
      expect(
        transactionRecordCodec.decode(
          transactionRecordCodec.encode({ ...decoded, stopReason }),
        ).stopReason,
      ).toBe(stopReason)
    },
  )

  it('rejects invalid transaction type and stop reason with exact context', () => {
    const badType = Buffer.from(TRANSACTION_BODY)
    badType[141] = 3
    expectFieldError(
      () => transactionRecordCodec.decode(badType),
      'transactionType',
      3,
    )

    const badReason = Buffer.from(TRANSACTION_BODY)
    badReason[149] = 0x91
    expectFieldError(
      () => transactionRecordCodec.decode(badReason),
      'stopReason',
      0x91,
    )
  })

  it('rejects invalid transaction BCD, forward VIN ASCII and CP56 fields', () => {
    const badId = Buffer.from(TRANSACTION_BODY)
    badId[0] = 0xfa
    expectFieldError(
      () => transactionRecordCodec.decode(badId),
      'transactionId',
      badId.subarray(0, 16),
    )

    const badVin = Buffer.from(TRANSACTION_BODY)
    badVin[124] = 0
    expectFieldError(
      () => transactionRecordCodec.decode(badVin),
      'vin',
      badVin.subarray(124, 141),
    )

    const badTime = Buffer.from(TRANSACTION_BODY)
    badTime[26] = 60
    expectFieldError(() => transactionRecordCodec.decode(badTime), 'startTime')
  })

  it('rejects short and extra bodies and out-of-range raw integers', () => {
    for (const length of [157, 159]) {
      try {
        transactionRecordCodec.decode(Buffer.alloc(length))
        throw new Error('Expected message validation to fail')
      } catch (error) {
        expect(error).toBeInstanceOf(MessageValidationError)
        expect(error).toMatchObject({
          code: 'INVALID_BODY_LENGTH',
          actualLength: length,
          expectedLength: 158,
        })
      }
    }

    const decoded = transactionRecordCodec.decode(TRANSACTION_BODY)
    expectFieldError(
      () =>
        transactionRecordCodec.encode({
          ...decoded,
          meterStartTenThousandths: 0x1_0000_0000_00n,
        }),
      'meterStartTenThousandths',
    )
    expectFieldError(
      () =>
        transactionRecordCodec.encode({
          ...decoded,
          sharp: { ...decoded.sharp, priceHundredThousandths: -1n },
        }),
      'sharp.priceHundredThousandths',
    )
  })
})

describe('type 0x40 transaction confirmation codec', () => {
  it.each([{ result: 0 }, { result: 1 }] as const)(
    'round-trips confirmation result $result',
    ({ result }) => {
      const body = Buffer.concat([TRANSACTION_ID, Buffer.from([result])])
      const decoded = transactionConfirmationCodec.decode(body)
      expect(decoded).toEqual({ transactionId: TRANSACTION_ID, result })
      expect(decoded.transactionId).not.toBe(TRANSACTION_ID)
      expect(transactionConfirmationCodec.encode(decoded)).toEqual(body)
    },
  )

  it('rejects invalid result, transaction ID and exact body lengths', () => {
    const invalidResult = Buffer.from(CONFIRMATION_BODY)
    invalidResult[16] = 2
    expectFieldError(
      () => transactionConfirmationCodec.decode(invalidResult),
      'result',
      2,
    )

    const invalidId = Buffer.from(CONFIRMATION_BODY)
    invalidId[0] = 0xfa
    expectFieldError(
      () => transactionConfirmationCodec.decode(invalidId),
      'transactionId',
    )

    for (const length of [16, 18]) {
      expect(() =>
        transactionConfirmationCodec.decode(Buffer.alloc(length)),
      ).toThrowError(MessageValidationError)
    }
  })
})
