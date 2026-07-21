import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import {
  codecMap,
  createGunCode,
  createPileCode,
  decodeMessage,
  type HardwareFaults,
  MessageValidationError,
  type MessageCodec,
  type MessageErrorCode,
} from '../../../src/core/protocol/messages'

const PILE_CODE = createPileCode('55031412782305')
const GUN_CODE = createGunCode('01')
const TRANSACTION_ID = Buffer.from('11223344556677889900112233445566', 'hex')
const COMMON = '112233445566778899001122334455665503141278230501'

const FIXTURES = {
  realtimeRequest: Buffer.from('5503141278230501', 'hex'),
  realtimeData: Buffer.from(
    `${COMMON}030001010941011e0102030405060708427d2c012d004e61bc0015ec6501d2760f020002`,
    'hex',
  ),
  bmsHandshake: Buffer.from(
    `${COMMON}01000103d2042e16594b43310102030427070e03020101004c444331323334353637383941424344450102030405060708`,
    'hex',
  ),
  bmsParameters: Buffer.from(
    `${COMMON}6009ce0a10274c1daf6b030019401fd007ac0d1810`,
    'hex',
  ),
  bmsChargingEnd: Buffer.from(`${COMMON}584101c8011e7358021027efcdab89`, 'hex'),
  bmsError: Buffer.from(`${COMMON}0100010000000000`, 'hex'),
  bmsStop: Buffer.from(`${COMMON}01000801`, 'hex'),
  chargerStop: Buffer.from(`${COMMON}04000108`, 'hex'),
  bmsDemand: Buffer.from(
    `${COMMON}6419ce0a023219f00a60f96358020019b80b2c01`,
    'hex',
  ),
  bmsInformation: Buffer.from(`${COMMON}fffa7f00006619`, 'hex'),
} as const

const CASES = [
  [0x12, 'realtimeRequest', 8],
  [0x13, 'realtimeData', 60],
  [0x15, 'bmsHandshake', 73],
  [0x17, 'bmsParameters', 45],
  [0x19, 'bmsChargingEnd', 39],
  [0x1b, 'bmsError', 32],
  [0x1d, 'bmsStop', 28],
  [0x21, 'chargerStop', 28],
  [0x23, 'bmsDemand', 44],
  [0x25, 'bmsInformation', 31],
] as const

type RecordMessage = Record<string, unknown>

function codecFor(type: number): MessageCodec<RecordMessage> {
  const codec = (
    codecMap as unknown as Record<number, MessageCodec<RecordMessage>>
  )[type]
  if (codec === undefined) {
    throw new Error(`Unsupported message type 0x${type.toString(16)}`)
  }
  return codec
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

describe('realtime and DC BMS codecs', () => {
  it.each(CASES)(
    'registers type %# with an exact %i-byte literal body',
    (type, name, length) => {
      const fixture = FIXTURES[name]

      expect(fixture).toHaveLength(length)
      const codec = codecFor(type)
      expect(codec.type).toBe(type)
      expect(codec.encode(codec.decode(fixture))).toEqual(fixture)
      expect(decodeMessage(type, fixture)).toMatchObject({
        kind: 'known',
        type,
      })
    },
  )

  it('decodes the 0x12 realtime request fields directly', () => {
    expect(codecFor(0x12).decode(FIXTURES.realtimeRequest)).toEqual({
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
    })
  })

  it('decodes every 0x13 field, LE integers, offset temperatures, and faults', () => {
    const decoded = codecFor(0x13).decode(FIXTURES.realtimeData)

    expect(decoded).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      status: 3,
      gunAtHome: 0,
      pluggedIn: 1,
      outputVoltageTenths: 2305,
      outputCurrentTenths: 321,
      gunTemperatureCelsius: -20,
      gunCableCode: 0x0807_0605_0403_0201n,
      socPercent: 66,
      batteryMaxTemperatureCelsius: 75,
      chargedMinutes: 300,
      remainingMinutes: 45,
      energyTenThousandths: 12_345_678n,
      lossEnergyTenThousandths: 23_456_789n,
      amountTenThousandths: 34_567_890n,
      hardwareFaults: {
        emergencyStop: false,
        noRectifierModule: false,
        outletOvertemperature: false,
        acSurgeProtection: false,
        dc20Communication: false,
        fc08Communication: false,
        meterCommunication: false,
        cardReaderCommunication: false,
        rc10Communication: true,
        fanControlBoard: false,
        dcFuse: false,
        highVoltageContactor: false,
        doorOpen: false,
      },
    })
    expect(decoded.transactionId).not.toBe(TRANSACTION_ID)
  })

  it('preserves protocol AC-zero sentinels without inventing BMS data', () => {
    const acBody = Buffer.from(
      `000000000000000000000000000000005503141278230501020100000000000000000000000000000000000000000000000000000000000000000000`,
      'hex',
    )
    const codec = codecFor(0x13)
    const decoded = codec.decode(acBody)

    expect(decoded).toMatchObject({
      status: 2,
      socPercent: 0,
      batteryMaxTemperatureCelsius: -50,
      remainingMinutes: 0,
      gunTemperatureCelsius: -50,
    })
    expect(codec.encode(decoded)).toEqual(acBody)
  })

  it('encodes hardware faults with protocol Bit1 as emergency stop and Bit2 as no rectifier module', () => {
    const codec = codecFor(0x13)
    const base = codec.decode(FIXTURES.realtimeData)
    const normalFaults: HardwareFaults = {
      emergencyStop: false,
      noRectifierModule: false,
      outletOvertemperature: false,
      acSurgeProtection: false,
      dc20Communication: false,
      fc08Communication: false,
      meterCommunication: false,
      cardReaderCommunication: false,
      rc10Communication: false,
      fanControlBoard: false,
      dcFuse: false,
      highVoltageContactor: false,
      doorOpen: false,
    }

    expect(codec.encode({ ...base, hardwareFaults: { ...normalFaults, emergencyStop: true } }).subarray(58, 60)).toEqual(Buffer.from('0200', 'hex'))
    expect(codec.encode({ ...base, hardwareFaults: { ...normalFaults, noRectifierModule: true } }).subarray(58, 60)).toEqual(Buffer.from('0400', 'hex'))
    expect(codec.decode(Buffer.concat([codec.encode({ ...base, hardwareFaults: normalFaults }).subarray(0, 58), Buffer.from('0200', 'hex')])).hardwareFaults).toMatchObject({
      emergencyStop: true,
      noRectifierModule: false,
    })
  })

  it('decodes the 0x15 handshake including a 17-byte VIN and owned buffers', () => {
    const source = Buffer.from(FIXTURES.bmsHandshake)
    const decoded = codecFor(0x15).decode(source)
    source.fill(0)

    expect(decoded).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      bmsProtocolVersion: Buffer.from('010001', 'hex'),
      batteryType: 3,
      ratedCapacityTenthsAh: 1234,
      ratedTotalVoltageTenths: 5678,
      manufacturer: 'YKC1',
      batteryPackSerial: Buffer.from('01020304', 'hex'),
      manufactureYear: 2024,
      manufactureMonth: 7,
      manufactureDay: 14,
      chargeCount: 66_051n,
      property: 1,
      vin: 'LDC123456789ABCDE',
      softwareVersion: Buffer.from('0102030405060708', 'hex'),
    })
  })

  it('decodes 0x17 signed current offsets and protocol-native integer units', () => {
    expect(codecFor(0x17).decode(FIXTURES.bmsParameters)).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      maxCellVoltageHundredths: 2400,
      maxChargeCurrentTenths: -1234,
      nominalEnergyTenths: 10_000,
      maxTotalVoltageTenths: 7500,
      maxTemperatureCelsius: 125,
      socTenthsPercent: 875,
      currentBatteryVoltageRaw: 6400,
      chargerMaxOutputVoltageTenths: 8000,
      chargerMinOutputVoltageTenths: 2000,
      chargerMaxOutputCurrentTenths: -500,
      chargerMinOutputCurrentTenths: 120,
    })
  })

  it('decodes every 0x19 charging-end field', () => {
    expect(codecFor(0x19).decode(FIXTURES.bmsChargingEnd)).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      stopSocPercent: 88,
      minCellVoltageHundredths: 321,
      maxCellVoltageHundredths: 456,
      minBatteryTemperatureCelsius: -20,
      maxBatteryTemperatureCelsius: 65,
      chargedMinutes: 600,
      outputEnergyTenths: 10_000,
      chargerNumber: 0x89ab_cdf0n,
    })
  })

  it('decodes 0x1b timeout status groups and one selected fault', () => {
    expect(codecFor(0x1b).decode(FIXTURES.bmsError)).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      chargerIdentification00Timeout: 1,
      chargerIdentificationAaTimeout: 0,
      chargerTimeSyncOrCapabilityTimeout: 0,
      chargerReadyTimeout: 0,
      chargerStatusTimeout: 1,
      chargerStopTimeout: 0,
      chargerStatisticsTimeout: 0,
      bmsOtherStatusBits: 0,
      bmsVehicleIdentificationTimeout: 0,
      bmsChargingParametersTimeout: 0,
      bmsReadyTimeout: 0,
      bmsStatusTimeout: 0,
      bmsDemandTimeout: 0,
      bmsStopTimeout: 0,
      bmsStatisticsTimeout: 0,
      chargerOtherStatusBits: 0,
    })
  })

  it('decodes 0x1d two-bit stop reasons, LE faults, and errors', () => {
    expect(codecFor(0x1d).decode(FIXTURES.bmsStop)).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      socTargetReached: 1,
      totalVoltageTargetReached: 0,
      cellVoltageTargetReached: 0,
      chargerInitiatedStop: 0,
      insulationFault: 0,
      outputConnectorOvertemperatureFault: 0,
      bmsOrConnectorOvertemperatureFault: 0,
      chargingConnectorFault: 0,
      batteryOvertemperatureFault: 0,
      highVoltageRelayFault: 2,
      voltageDetectionPoint2Fault: 0,
      otherFault: 0,
      overcurrentError: 1,
      abnormalVoltageError: 0,
    })
  })

  it('decodes 0x21 charger stop bitfields', () => {
    expect(codecFor(0x21).decode(FIXTURES.chargerStop)).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      conditionReached: 0,
      manualStop: 1,
      faultStop: 0,
      bmsInitiatedStop: 0,
      chargerOvertemperatureFault: 0,
      chargingConnectorFault: 0,
      chargerInternalOvertemperatureFault: 0,
      energyTransferFault: 0,
      emergencyStopFault: 1,
      otherFault: 0,
      currentMismatchError: 0,
      abnormalVoltageError: 2,
    })
  })

  it('decodes 0x23 signed currents and packed maximum cell voltage/group', () => {
    expect(codecFor(0x23).decode(FIXTURES.bmsDemand)).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      requestedVoltageTenths: 6500,
      requestedCurrentTenths: -1234,
      chargingMode: 2,
      measuredVoltageTenths: 6450,
      measuredCurrentTenths: -1200,
      maxCellVoltageHundredths: 2400,
      maxCellVoltageGroup: 15,
      socPercent: 99,
      remainingMinutes: 600,
      chargerOutputVoltageTenths: 6400,
      chargerOutputCurrentTenths: -1000,
      chargedMinutes: 300,
    })
  })

  it('decodes 0x25 offset indexes, temperatures, and two-bit statuses', () => {
    expect(codecFor(0x25).decode(FIXTURES.bmsInformation)).toEqual({
      transactionId: TRANSACTION_ID,
      pileCode: PILE_CODE,
      gunCode: GUN_CODE,
      maxCellVoltageNumber: 256,
      maxBatteryTemperatureCelsius: 200,
      maxTemperaturePoint: 128,
      minBatteryTemperatureCelsius: -50,
      minTemperaturePoint: 1,
      cellVoltageStatus: 2,
      socStatus: 1,
      chargingOvercurrentStatus: 2,
      batteryOvertemperatureStatus: 1,
      insulationStatus: 1,
      outputConnectorStatus: 2,
      chargingPermission: 1,
    })
  })

  it.each(CASES)(
    'rejects short and extra bodies for known type %#',
    (type, name) => {
      const codec = codecFor(type)
      const fixture = FIXTURES[name]

      expectMessageError(
        () => codec.decode(fixture.subarray(0, -1)),
        'INVALID_BODY_LENGTH',
      )
      expectMessageError(
        () => codec.decode(Buffer.concat([fixture, Buffer.from([0])])),
        'INVALID_BODY_LENGTH',
      )
    },
  )

  it('rejects invalid transaction IDs, VINs, BCD, enum, and offset ranges on encode', () => {
    const handshake = codecFor(0x15).decode(FIXTURES.bmsHandshake)
    expectMessageError(
      () =>
        codecFor(0x15).encode({
          ...handshake,
          transactionId: Buffer.alloc(15),
        }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () => codecFor(0x15).encode({ ...handshake, vin: 'SHORT' }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () =>
        codecFor(0x15).encode({
          ...handshake,
          vin: `LDC123456789ABCD\u0000`,
        }),
      'INVALID_FIELD',
    )

    const parameters = codecFor(0x17).decode(FIXTURES.bmsParameters)
    expectMessageError(
      () =>
        codecFor(0x17).encode({
          ...parameters,
          maxChargeCurrentTenths: -4001,
        }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () =>
        codecFor(0x17).encode({
          ...parameters,
          chargerMaxOutputCurrentTenths: 61_536,
        }),
      'INVALID_FIELD',
    )

    const malformedPile = Buffer.from(FIXTURES.realtimeRequest)
    malformedPile[0] = 0xfa
    expectMessageError(
      () => codecFor(0x12).decode(malformedPile),
      'INVALID_FIELD',
    )
  })

  it('accepts maximum legal offset and packed-field values', () => {
    const parameters = codecFor(0x17).decode(FIXTURES.bmsParameters)
    const encodedParameters = codecFor(0x17).encode({
      ...parameters,
      maxChargeCurrentTenths: 61_535,
      chargerMaxOutputCurrentTenths: 61_535,
      chargerMinOutputCurrentTenths: -4000,
    })
    expect(encodedParameters.subarray(26, 28)).toEqual(
      Buffer.from('ffff', 'hex'),
    )

    const information = codecFor(0x25).decode(FIXTURES.bmsInformation)
    expect(
      codecFor(0x25).decode(
        codecFor(0x25).encode({
          ...information,
          maxCellVoltageNumber: 256,
          maxTemperaturePoint: 128,
          minTemperaturePoint: 128,
          maxBatteryTemperatureCelsius: 200,
          minBatteryTemperatureCelsius: 200,
        }),
      ),
    ).toMatchObject({
      maxCellVoltageNumber: 256,
      maxTemperaturePoint: 128,
      minTemperaturePoint: 128,
      maxBatteryTemperatureCelsius: 200,
      minBatteryTemperatureCelsius: 200,
    })
  })

  it('rejects an out-of-range BMS temperature on decode', () => {
    const malformed = Buffer.from(FIXTURES.bmsInformation)
    malformed[25] = 251

    expectMessageError(() => codecFor(0x25).decode(malformed), 'INVALID_FIELD')
  })

  it.each([
    [26, 'maxTemperaturePoint', 0x00, 1],
    [26, 'maxTemperaturePoint', 0x7f, 128],
    [28, 'minTemperaturePoint', 0x00, 1],
    [28, 'minTemperaturePoint', 0x7f, 128],
  ] as const)(
    'decodes the 0x25 %s wire boundary %# as %i',
    (offset, field, raw, expected) => {
      const body = Buffer.from(FIXTURES.bmsInformation)
      body[offset] = raw

      expect(codecFor(0x25).decode(body)).toMatchObject({
        [field]: expected,
      })
    },
  )

  it.each([
    [26, 'maxTemperaturePoint', 0x80, 129],
    [26, 'maxTemperaturePoint', 0xff, 256],
    [28, 'minTemperaturePoint', 0x80, 129],
    [28, 'minTemperaturePoint', 0xff, 256],
  ] as const)(
    'rejects the 0x25 %s wire value %# with exact context',
    (offset, field, raw, actual) => {
      const body = Buffer.from(FIXTURES.bmsInformation)
      body[offset] = raw

      try {
        codecFor(0x25).decode(body)
        throw new Error('Expected message validation to fail')
      } catch (error) {
        expect(error).toBeInstanceOf(MessageValidationError)
        expect(error).toMatchObject({
          category: 'message',
          code: 'INVALID_FIELD',
          field,
          actual,
        })
      }
    },
  )

  it('converts the 0x19 one-based charger number at both wire boundaries', () => {
    const codec = codecFor(0x19)
    const minimum = Buffer.from(FIXTURES.bmsChargingEnd)
    minimum.fill(0, 35, 39)
    const maximum = Buffer.from(FIXTURES.bmsChargingEnd)
    maximum.fill(0xff, 35, 39)

    expect(codec.decode(minimum)).toMatchObject({ chargerNumber: 1n })
    expect(codec.encode(codec.decode(minimum))).toEqual(minimum)
    expect(codec.decode(maximum)).toMatchObject({
      chargerNumber: 0x1_0000_0000n,
    })
    expect(codec.encode(codec.decode(maximum))).toEqual(maximum)

    const valid = codec.decode(FIXTURES.bmsChargingEnd)
    expectMessageError(
      () => codec.encode({ ...valid, chargerNumber: 0n }),
      'INVALID_FIELD',
    )
    expectMessageError(
      () => codec.encode({ ...valid, chargerNumber: 0x1_0000_0001n }),
      'INVALID_FIELD',
    )
  })

  it('rejects status value 3 and nonzero reserved bits on decode and encode', () => {
    for (const [type, name, offset] of [
      [0x1b, 'bmsError', 24],
      [0x1d, 'bmsStop', 24],
      [0x21, 'chargerStop', 24],
      [0x25, 'bmsInformation', 29],
    ] as const) {
      const malformed = Buffer.from(FIXTURES[name])
      malformed[offset] = (malformed[offset] & 0xfc) | 0x03
      expectMessageError(
        () => codecFor(type).decode(malformed),
        'INVALID_FIELD',
      )
    }

    const reserved = Buffer.from(FIXTURES.bmsStop)
    reserved[27] |= 0x10
    expectMessageError(() => codecFor(0x1d).decode(reserved), 'INVALID_FIELD')

    const stop = codecFor(0x1d).decode(FIXTURES.bmsStop)
    expectMessageError(
      () => codecFor(0x1d).encode({ ...stop, insulationFault: 3 }),
      'INVALID_FIELD',
    )
  })

  it('round-trips all-zero normal two-bit status frames', () => {
    for (const [type, suffix] of [
      [0x1b, '0000000000000000'],
      [0x1d, '00000000'],
      [0x21, '00000000'],
    ] as const) {
      const body = Buffer.from(`${COMMON}${suffix}`, 'hex')
      const codec = codecFor(type)
      expect(codec.encode(codec.decode(body))).toEqual(body)
    }
  })
})
