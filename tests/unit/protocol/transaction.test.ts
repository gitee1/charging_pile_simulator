import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { decodeFrame, encodeFrame } from '../../../src/core/protocol/frame'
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

const TRANSACTION_BODY = Buffer.from(
  '55031412782305012018061910262392550314127823050198b70e1130031440e20f12300314a1860100122700001327000014270000410d0300224e0000234e0000244e0000e1930400327500003375000034750000811a0600429c0000439c0000449c000005040302010e0d0c0b0a55c3000056c3000057c300004c4443313233343536373839414243444505000010133003144500000000d14b0a54',
  'hex',
)

const ZERO_VIN_TRANSACTION_BODY = Buffer.from(
  '55031412782305012018061910262392550314127823050198b70e1130031440e20f12300314a1860100122700001327000014270000410d0300224e0000234e0000244e0000e1930400327500003375000034750000811a0600429c0000439c0000449c000005040302010e0d0c0b0a55c3000056c3000057c30000000000000000000000000000000000000005000010133003144500000000d14b0a54',
  'hex',
)

const CONFIRMATION_BODY = Buffer.from(
  '5503141278230501201806191026239201',
  'hex',
)

const TRANSACTION_FRAME = Buffer.from(
  '68a22381003b55031412782305012018061910262392550314127823050198b70e1130031440e20f12300314a1860100122700001327000014270000410d0300224e0000234e0000244e0000e1930400327500003375000034750000811a0600429c0000439c0000449c000005040302010e0d0c0b0a55c3000056c3000057c300004c4443313233343536373839414243444505000010133003144500000000d14b0a54dd6e',
  'hex',
)

const CONFIRMATION_FRAME = Buffer.from(
  '68152381004055031412782305012018061910262392015e74',
  'hex',
)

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
  it('accepts the complete independent literal with exact frame metadata', () => {
    const mutableBody = Buffer.from(TRANSACTION_BODY)
    const decoded = transactionRecordCodec.decode(mutableBody)
    mutableBody.fill(0)

    expect(decoded).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE,
      gunCode: GUN,
      startTime: new Date(2020, 2, 16, 17, 14, 47),
      endTime: new Date(2020, 2, 16, 18, 15, 57, 920),
      sharp: {
        priceHundredThousandths: 100_001n,
        energyTenThousandths: 10_002n,
        lossEnergyTenThousandths: 10_003n,
        amountTenThousandths: 10_004n,
      },
      peak: {
        priceHundredThousandths: 200_001n,
        energyTenThousandths: 20_002n,
        lossEnergyTenThousandths: 20_003n,
        amountTenThousandths: 20_004n,
      },
      flat: {
        priceHundredThousandths: 300_001n,
        energyTenThousandths: 30_002n,
        lossEnergyTenThousandths: 30_003n,
        amountTenThousandths: 30_004n,
      },
      valley: {
        priceHundredThousandths: 400_001n,
        energyTenThousandths: 40_002n,
        lossEnergyTenThousandths: 40_003n,
        amountTenThousandths: 40_004n,
      },
      meterStartTenThousandths: 0x01_0203_0405n,
      meterEndTenThousandths: 0x0a_0b0c_0d0en,
      totalEnergyTenThousandths: 50_005n,
      totalLossEnergyTenThousandths: 50_006n,
      totalAmountTenThousandths: 50_007n,
      vin: VIN,
      transactionType: 5,
      transactionTime: new Date(2020, 2, 16, 19, 16, 0),
      stopReason: 0x45,
      physicalCard: PHYSICAL_CARD,
    })
    expect(transactionRecordCodec.encode(decoded)).toEqual(TRANSACTION_BODY)

    const frame = decodeFrame(TRANSACTION_FRAME)
    expect(TRANSACTION_FRAME[1]).toBe(162)
    expect(frame).toMatchObject({
      sequence: 0x8123,
      type: 0x3b,
      body: TRANSACTION_BODY,
    })
    expect(transactionRecordCodec.decode(frame.body)).toEqual(decoded)
    expect(encodeFrame(frame)).toEqual(TRANSACTION_FRAME)
  })

  it('round-trips the PDF all-zero type 0x3b VIN as an empty domain VIN', () => {
    const decoded = transactionRecordCodec.decode(ZERO_VIN_TRANSACTION_BODY)

    expect(decoded.vin).toBe('')
    expect(transactionRecordCodec.encode(decoded)).toEqual(
      ZERO_VIN_TRANSACTION_BODY,
    )
    expect(
      transactionRecordCodec
        .encode({
          ...transactionRecordCodec.decode(TRANSACTION_BODY),
          vin: '',
        })
        .subarray(124, 141),
    ).toEqual(Buffer.alloc(17))
  })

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
    expectFieldError(
      () => transactionRecordCodec.decode(badTime),
      'startTime',
      badTime.subarray(24, 31),
    )
  })

  it('preserves primitive BCD and CP56 causes in validation errors', () => {
    const badId = Buffer.from(TRANSACTION_BODY)
    badId[0] = 0xfa
    try {
      transactionRecordCodec.decode(badId)
      throw new Error('Expected message validation to fail')
    } catch (error) {
      expect(error).toBeInstanceOf(MessageValidationError)
      expect((error as MessageValidationError).cause).toBeInstanceOf(RangeError)
      expect((error as MessageValidationError).cause).toMatchObject({
        message: 'BCD buffer contains an invalid nibble',
      })
    }

    const badTime = Buffer.from(TRANSACTION_BODY)
    badTime[26] = 60
    try {
      transactionRecordCodec.decode(badTime)
      throw new Error('Expected message validation to fail')
    } catch (error) {
      expect(error).toBeInstanceOf(MessageValidationError)
      expect((error as MessageValidationError).cause).toBeInstanceOf(RangeError)
      expect((error as MessageValidationError).cause).toMatchObject({
        message: 'CP56Time2a minute contains reserved bits or is out of range',
      })
    }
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
      0x1_0000_0000_00n,
    )
    expectFieldError(
      () =>
        transactionRecordCodec.encode({
          ...decoded,
          sharp: { ...decoded.sharp, priceHundredThousandths: -1n },
        }),
      'sharp.priceHundredThousandths',
      -1n,
    )
  })
})

describe('type 0x40 transaction confirmation codec', () => {
  it('accepts the complete independent literal with exact frame metadata', () => {
    const mutableBody = Buffer.from(CONFIRMATION_BODY)
    const decoded = transactionConfirmationCodec.decode(mutableBody)
    mutableBody.fill(0)

    expect(decoded).toEqual({ transactionId: TRANSACTION_ID, result: 1 })
    expect(transactionConfirmationCodec.encode(decoded)).toEqual(
      CONFIRMATION_BODY,
    )

    const frame = decodeFrame(CONFIRMATION_FRAME)
    expect(CONFIRMATION_BODY).toHaveLength(17)
    expect(CONFIRMATION_FRAME[1]).toBe(21)
    expect(frame).toMatchObject({
      sequence: 0x8123,
      type: 0x40,
      body: CONFIRMATION_BODY,
    })
    expect(transactionConfirmationCodec.decode(frame.body)).toEqual(decoded)
    expect(encodeFrame(frame)).toEqual(CONFIRMATION_FRAME)
  })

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
