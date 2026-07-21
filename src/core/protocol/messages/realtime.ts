import { Buffer } from 'node:buffer'

import {
  decodeAscii,
  decodeBcd,
  encodeAscii,
  readUIntLE,
  writeUIntLE,
} from '../bytes'
import {
  assertEnum,
  createGunCode,
  createPileCode,
  decodeField,
  invalidField,
  MessageType,
  type BmsChargingEnd,
  type BmsDemand,
  type BmsError,
  type BmsHandshake,
  type BmsInformation,
  type BmsParameters,
  type BmsStop,
  type ChargerStop,
  type HardwareFaults,
  type RealtimeData,
  type RealtimeRequest,
  type TransactionMessage,
  type TwoBitStatus,
} from '../message-types'
import {
  decodeBcdField,
  encodeBcdField,
  enumValue,
  exactBodyCodec,
} from './codec-helpers'

const CURRENT_OFFSET_TENTHS = 4000

function integer(
  value: number,
  field: string,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    invalidField(field, value)
  }
  return value
}

function uint(body: Buffer, offset: number, bytes: number): number {
  return Number(readUIntLE(body, offset, bytes))
}

function uintBytes(value: number, bytes: number, field: string): Buffer {
  const maximum = 2 ** (bytes * 8) - 1
  integer(value, field, 0, maximum)
  return writeUIntLE(BigInt(value), bytes)
}

function bigintBytes(value: bigint, bytes: number, field: string): Buffer {
  if (typeof value !== 'bigint') {
    invalidField(field, value)
  }
  return decodeField(field, () => writeUIntLE(value, bytes))
}

function fixedBuffer(value: Buffer, bytes: number, field: string): Buffer {
  if (!Buffer.isBuffer(value) || value.length !== bytes) {
    invalidField(field, value)
  }
  return Buffer.from(value)
}

function decodeTransactionHeader(body: Buffer): TransactionMessage {
  const transactionId = body.subarray(0, 16)
  decodeField('transactionId', () => decodeBcd(transactionId))
  return {
    transactionId: Buffer.from(transactionId),
    pileCode: decodeBcdField(body, 16, 7, 'pileCode', createPileCode),
    gunCode: decodeBcdField(body, 23, 1, 'gunCode', createGunCode),
  }
}

function encodeTransactionHeader(message: TransactionMessage): Buffer {
  const transactionId = fixedBuffer(message.transactionId, 16, 'transactionId')
  decodeField('transactionId', () => decodeBcd(transactionId))
  return Buffer.concat([
    transactionId,
    encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
    encodeBcdField(createGunCode(message.gunCode), 1, 'gunCode'),
  ])
}

function decodeTemperature(raw: number): number {
  return raw - 50
}

function encodeTemperature(
  value: number,
  field: string,
  maximum = 205,
): number {
  integer(value, field, -50, maximum)
  return value + 50
}

function decodeCurrent(raw: number): number {
  return raw - CURRENT_OFFSET_TENTHS
}

function encodeCurrent(value: number, field: string): Buffer {
  integer(value, field, -CURRENT_OFFSET_TENTHS, 0xffff - CURRENT_OFFSET_TENTHS)
  return uintBytes(value + CURRENT_OFFSET_TENTHS, 2, field)
}

function exactAscii(value: string, bytes: number, field: string): Buffer {
  if (typeof value !== 'string' || value.length !== bytes) {
    invalidField(field, value)
  }
  const encoded = decodeField(field, () => encodeAscii(value, bytes))
  if (encoded.includes(0)) {
    invalidField(field, value)
  }
  return encoded
}

function decodeExactAscii(
  body: Buffer,
  offset: number,
  bytes: number,
  field: string,
): string {
  const value = body.subarray(offset, offset + bytes)
  if (value.includes(0)) {
    invalidField(field, Buffer.from(value))
  }
  return decodeField(field, () => decodeAscii(value))
}

function decodeTwoBit(
  value: number,
  shift: number,
  field: string,
): TwoBitStatus {
  return enumValue((value >> shift) & 0x03, [0, 1, 2], field)
}

function encodeTwoBits(fields: readonly (readonly [string, number])[]): number {
  let result = 0
  fields.forEach(([field, value], index) => {
    assertEnum(value, [0, 1, 2], field)
    result |= value << (index * 2)
  })
  return result
}

function assertReserved(value: number, mask: number, field: string): void {
  if ((value & mask) !== 0) {
    invalidField(field, value)
  }
}

function decodeHardwareFaults(value: number): HardwareFaults {
  assertReserved(value, 0xc001, 'hardwareFaults.reserved')
  const names = [
    'emergencyStop',
    'noRectifierModule',
    'outletOvertemperature',
    'acSurgeProtection',
    'dc20Communication',
    'fc08Communication',
    'meterCommunication',
    'cardReaderCommunication',
    'rc10Communication',
    'fanControlBoard',
    'dcFuse',
    'highVoltageContactor',
    'doorOpen',
  ] as const
  return Object.fromEntries(
    names.map((name, index) => [name, (value & (1 << (index + 1))) !== 0]),
  ) as unknown as HardwareFaults
}

function encodeHardwareFaults(faults: HardwareFaults): Buffer {
  if (typeof faults !== 'object' || faults === null) {
    invalidField('hardwareFaults', faults)
  }
  const names = [
    'emergencyStop',
    'noRectifierModule',
    'outletOvertemperature',
    'acSurgeProtection',
    'dc20Communication',
    'fc08Communication',
    'meterCommunication',
    'cardReaderCommunication',
    'rc10Communication',
    'fanControlBoard',
    'dcFuse',
    'highVoltageContactor',
    'doorOpen',
  ] as const
  let value = 0
  names.forEach((name, index) => {
    if (typeof faults[name] !== 'boolean') {
      invalidField(`hardwareFaults.${name}`, faults[name])
    }
    if (faults[name]) value |= 1 << (index + 1)
  })
  return uintBytes(value, 2, 'hardwareFaults')
}

export const realtimeRequestCodec = exactBodyCodec<RealtimeRequest>(
  MessageType.REALTIME_REQUEST,
  8,
  {
    decode: (body) => ({
      pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
      gunCode: decodeBcdField(body, 7, 1, 'gunCode', createGunCode),
    }),
    encode: (message) =>
      Buffer.concat([
        encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
        encodeBcdField(createGunCode(message.gunCode), 1, 'gunCode'),
      ]),
  },
)

export const realtimeDataCodec = exactBodyCodec<RealtimeData>(
  MessageType.REALTIME_DATA,
  60,
  {
    decode: (body) => {
      const socPercent = body[40]
      if (socPercent > 100) invalidField('socPercent', socPercent)
      return {
        ...decodeTransactionHeader(body),
        status: enumValue(body[24], [0, 1, 2, 3], 'status'),
        gunAtHome: enumValue(body[25], [0, 1, 2], 'gunAtHome'),
        pluggedIn: enumValue(body[26], [0, 1], 'pluggedIn'),
        outputVoltageTenths: uint(body, 27, 2),
        outputCurrentTenths: uint(body, 29, 2),
        gunTemperatureCelsius: decodeTemperature(body[31]),
        gunCableCode: readUIntLE(body, 32, 8),
        socPercent,
        batteryMaxTemperatureCelsius: decodeTemperature(body[41]),
        chargedMinutes: uint(body, 42, 2),
        remainingMinutes: uint(body, 44, 2),
        energyTenThousandths: readUIntLE(body, 46, 4),
        lossEnergyTenThousandths: readUIntLE(body, 50, 4),
        amountTenThousandths: readUIntLE(body, 54, 4),
        hardwareFaults: decodeHardwareFaults(uint(body, 58, 2)),
      }
    },
    encode: (message) => {
      assertEnum(message.status, [0, 1, 2, 3], 'status')
      assertEnum(message.gunAtHome, [0, 1, 2], 'gunAtHome')
      assertEnum(message.pluggedIn, [0, 1], 'pluggedIn')
      integer(message.socPercent, 'socPercent', 0, 100)
      return Buffer.concat([
        encodeTransactionHeader(message),
        Buffer.from([message.status, message.gunAtHome, message.pluggedIn]),
        uintBytes(message.outputVoltageTenths, 2, 'outputVoltageTenths'),
        uintBytes(message.outputCurrentTenths, 2, 'outputCurrentTenths'),
        Buffer.from([
          encodeTemperature(
            message.gunTemperatureCelsius,
            'gunTemperatureCelsius',
          ),
        ]),
        bigintBytes(message.gunCableCode, 8, 'gunCableCode'),
        Buffer.from([
          message.socPercent,
          encodeTemperature(
            message.batteryMaxTemperatureCelsius,
            'batteryMaxTemperatureCelsius',
          ),
        ]),
        uintBytes(message.chargedMinutes, 2, 'chargedMinutes'),
        uintBytes(message.remainingMinutes, 2, 'remainingMinutes'),
        bigintBytes(message.energyTenThousandths, 4, 'energyTenThousandths'),
        bigintBytes(
          message.lossEnergyTenThousandths,
          4,
          'lossEnergyTenThousandths',
        ),
        bigintBytes(message.amountTenThousandths, 4, 'amountTenThousandths'),
        encodeHardwareFaults(message.hardwareFaults),
      ])
    },
  },
)

export const bmsHandshakeCodec = exactBodyCodec<BmsHandshake>(
  MessageType.BMS_HANDSHAKE,
  73,
  {
    decode: (body) => {
      const manufactureYear = body[40] + 1985
      const manufactureMonth = body[41]
      const manufactureDay = body[42]
      integer(manufactureYear, 'manufactureYear', 1985, 2235)
      integer(manufactureMonth, 'manufactureMonth', 1, 12)
      integer(manufactureDay, 'manufactureDay', 1, 31)
      if (body[47] !== 0) invalidField('reserved', body[47])
      return {
        ...decodeTransactionHeader(body),
        bmsProtocolVersion: Buffer.from(body.subarray(24, 27)),
        batteryType: enumValue(
          body[27],
          [1, 2, 3, 4, 5, 6, 7, 8, 255],
          'batteryType',
        ),
        ratedCapacityTenthsAh: uint(body, 28, 2),
        ratedTotalVoltageTenths: uint(body, 30, 2),
        manufacturer: decodeField('manufacturer', () =>
          decodeAscii(body.subarray(32, 36)),
        ),
        batteryPackSerial: Buffer.from(body.subarray(36, 40)),
        manufactureYear,
        manufactureMonth,
        manufactureDay,
        chargeCount: readUIntLE(body, 43, 3),
        property: enumValue(body[46], [0, 1], 'property'),
        vin: decodeExactAscii(body, 48, 17, 'vin'),
        softwareVersion: Buffer.from(body.subarray(65, 73)),
      }
    },
    encode: (message) => {
      assertEnum(
        message.batteryType,
        [1, 2, 3, 4, 5, 6, 7, 8, 255],
        'batteryType',
      )
      integer(message.manufactureYear, 'manufactureYear', 1985, 2235)
      integer(message.manufactureMonth, 'manufactureMonth', 1, 12)
      integer(message.manufactureDay, 'manufactureDay', 1, 31)
      assertEnum(message.property, [0, 1], 'property')
      return Buffer.concat([
        encodeTransactionHeader(message),
        fixedBuffer(message.bmsProtocolVersion, 3, 'bmsProtocolVersion'),
        Buffer.from([message.batteryType]),
        uintBytes(message.ratedCapacityTenthsAh, 2, 'ratedCapacityTenthsAh'),
        uintBytes(
          message.ratedTotalVoltageTenths,
          2,
          'ratedTotalVoltageTenths',
        ),
        decodeField('manufacturer', () => encodeAscii(message.manufacturer, 4)),
        fixedBuffer(message.batteryPackSerial, 4, 'batteryPackSerial'),
        Buffer.from([
          message.manufactureYear - 1985,
          message.manufactureMonth,
          message.manufactureDay,
        ]),
        bigintBytes(message.chargeCount, 3, 'chargeCount'),
        Buffer.from([message.property, 0]),
        exactAscii(message.vin, 17, 'vin'),
        fixedBuffer(message.softwareVersion, 8, 'softwareVersion'),
      ])
    },
  },
)

export const bmsParametersCodec = exactBodyCodec<BmsParameters>(
  MessageType.BMS_PARAMETERS,
  45,
  {
    decode: (body) => {
      const maxCellVoltageHundredths = uint(body, 24, 2)
      const nominalEnergyTenths = uint(body, 28, 2)
      const maxTemperatureCelsius = decodeTemperature(body[32])
      const socTenthsPercent = uint(body, 33, 2)
      integer(maxCellVoltageHundredths, 'maxCellVoltageHundredths', 0, 2400)
      integer(nominalEnergyTenths, 'nominalEnergyTenths', 0, 10_000)
      integer(maxTemperatureCelsius, 'maxTemperatureCelsius', -50, 200)
      integer(socTenthsPercent, 'socTenthsPercent', 0, 1000)
      return {
        ...decodeTransactionHeader(body),
        maxCellVoltageHundredths,
        maxChargeCurrentTenths: decodeCurrent(uint(body, 26, 2)),
        nominalEnergyTenths,
        maxTotalVoltageTenths: uint(body, 30, 2),
        maxTemperatureCelsius,
        socTenthsPercent,
        currentBatteryVoltageRaw: uint(body, 35, 2),
        chargerMaxOutputVoltageTenths: uint(body, 37, 2),
        chargerMinOutputVoltageTenths: uint(body, 39, 2),
        chargerMaxOutputCurrentTenths: decodeCurrent(uint(body, 41, 2)),
        chargerMinOutputCurrentTenths: decodeCurrent(uint(body, 43, 2)),
      }
    },
    encode: (message) => {
      integer(
        message.maxCellVoltageHundredths,
        'maxCellVoltageHundredths',
        0,
        2400,
      )
      integer(message.nominalEnergyTenths, 'nominalEnergyTenths', 0, 10_000)
      integer(message.maxTemperatureCelsius, 'maxTemperatureCelsius', -50, 200)
      integer(message.socTenthsPercent, 'socTenthsPercent', 0, 1000)
      return Buffer.concat([
        encodeTransactionHeader(message),
        uintBytes(
          message.maxCellVoltageHundredths,
          2,
          'maxCellVoltageHundredths',
        ),
        encodeCurrent(message.maxChargeCurrentTenths, 'maxChargeCurrentTenths'),
        uintBytes(message.nominalEnergyTenths, 2, 'nominalEnergyTenths'),
        uintBytes(message.maxTotalVoltageTenths, 2, 'maxTotalVoltageTenths'),
        Buffer.from([
          encodeTemperature(
            message.maxTemperatureCelsius,
            'maxTemperatureCelsius',
            200,
          ),
        ]),
        uintBytes(message.socTenthsPercent, 2, 'socTenthsPercent'),
        uintBytes(
          message.currentBatteryVoltageRaw,
          2,
          'currentBatteryVoltageRaw',
        ),
        uintBytes(
          message.chargerMaxOutputVoltageTenths,
          2,
          'chargerMaxOutputVoltageTenths',
        ),
        uintBytes(
          message.chargerMinOutputVoltageTenths,
          2,
          'chargerMinOutputVoltageTenths',
        ),
        encodeCurrent(
          message.chargerMaxOutputCurrentTenths,
          'chargerMaxOutputCurrentTenths',
        ),
        encodeCurrent(
          message.chargerMinOutputCurrentTenths,
          'chargerMinOutputCurrentTenths',
        ),
      ])
    },
  },
)

export const bmsChargingEndCodec = exactBodyCodec<BmsChargingEnd>(
  MessageType.BMS_CHARGING_END,
  39,
  {
    decode: (body) => {
      const stopSocPercent = body[24]
      const minCellVoltageHundredths = uint(body, 25, 2)
      const maxCellVoltageHundredths = uint(body, 27, 2)
      const minBatteryTemperatureCelsius = decodeTemperature(body[29])
      const maxBatteryTemperatureCelsius = decodeTemperature(body[30])
      const chargedMinutes = uint(body, 31, 2)
      const outputEnergyTenths = uint(body, 33, 2)
      integer(stopSocPercent, 'stopSocPercent', 0, 100)
      integer(minCellVoltageHundredths, 'minCellVoltageHundredths', 0, 2400)
      integer(maxCellVoltageHundredths, 'maxCellVoltageHundredths', 0, 2400)
      integer(
        minBatteryTemperatureCelsius,
        'minBatteryTemperatureCelsius',
        -50,
        200,
      )
      integer(
        maxBatteryTemperatureCelsius,
        'maxBatteryTemperatureCelsius',
        -50,
        200,
      )
      integer(chargedMinutes, 'chargedMinutes', 0, 600)
      integer(outputEnergyTenths, 'outputEnergyTenths', 0, 10_000)
      return {
        ...decodeTransactionHeader(body),
        stopSocPercent,
        minCellVoltageHundredths,
        maxCellVoltageHundredths,
        minBatteryTemperatureCelsius,
        maxBatteryTemperatureCelsius,
        chargedMinutes,
        outputEnergyTenths,
        chargerNumber: readUIntLE(body, 35, 4) + 1n,
      }
    },
    encode: (message) => {
      integer(message.stopSocPercent, 'stopSocPercent', 0, 100)
      integer(
        message.minCellVoltageHundredths,
        'minCellVoltageHundredths',
        0,
        2400,
      )
      integer(
        message.maxCellVoltageHundredths,
        'maxCellVoltageHundredths',
        0,
        2400,
      )
      integer(message.chargedMinutes, 'chargedMinutes', 0, 600)
      integer(message.outputEnergyTenths, 'outputEnergyTenths', 0, 10_000)
      if (
        typeof message.chargerNumber !== 'bigint' ||
        message.chargerNumber < 1n ||
        message.chargerNumber > 0x1_0000_0000n
      ) {
        invalidField('chargerNumber', message.chargerNumber)
      }
      return Buffer.concat([
        encodeTransactionHeader(message),
        Buffer.from([message.stopSocPercent]),
        uintBytes(
          message.minCellVoltageHundredths,
          2,
          'minCellVoltageHundredths',
        ),
        uintBytes(
          message.maxCellVoltageHundredths,
          2,
          'maxCellVoltageHundredths',
        ),
        Buffer.from([
          encodeTemperature(
            message.minBatteryTemperatureCelsius,
            'minBatteryTemperatureCelsius',
            200,
          ),
          encodeTemperature(
            message.maxBatteryTemperatureCelsius,
            'maxBatteryTemperatureCelsius',
            200,
          ),
        ]),
        uintBytes(message.chargedMinutes, 2, 'chargedMinutes'),
        uintBytes(message.outputEnergyTenths, 2, 'outputEnergyTenths'),
        bigintBytes(message.chargerNumber - 1n, 4, 'chargerNumber'),
      ])
    },
  },
)

export const bmsErrorCodec = exactBodyCodec<BmsError>(
  MessageType.BMS_ERROR,
  32,
  {
    decode: (body) => {
      const bytes = body.subarray(24, 32)
      assertReserved(bytes[0], 0xf0, 'chargerIdentification.reserved')
      assertReserved(bytes[1], 0xf0, 'chargerPreparation.reserved')
      assertReserved(bytes[2], 0xf0, 'chargerCharging.reserved')
      assertReserved(bytes[4], 0xfc, 'bmsIdentification.reserved')
      assertReserved(bytes[5], 0xf0, 'bmsPreparation.reserved')
      assertReserved(bytes[6], 0xc0, 'bmsCharging.reserved')
      return {
        ...decodeTransactionHeader(body),
        chargerIdentification00Timeout: decodeTwoBit(
          bytes[0],
          0,
          'chargerIdentification00Timeout',
        ),
        chargerIdentificationAaTimeout: decodeTwoBit(
          bytes[0],
          2,
          'chargerIdentificationAaTimeout',
        ),
        chargerTimeSyncOrCapabilityTimeout: decodeTwoBit(
          bytes[1],
          0,
          'chargerTimeSyncOrCapabilityTimeout',
        ),
        chargerReadyTimeout: decodeTwoBit(bytes[1], 2, 'chargerReadyTimeout'),
        chargerStatusTimeout: decodeTwoBit(bytes[2], 0, 'chargerStatusTimeout'),
        chargerStopTimeout: decodeTwoBit(bytes[2], 2, 'chargerStopTimeout'),
        chargerStatisticsTimeout: decodeTwoBit(
          bytes[3],
          0,
          'chargerStatisticsTimeout',
        ),
        bmsOtherStatusBits: bytes[3] >> 2,
        bmsVehicleIdentificationTimeout: decodeTwoBit(
          bytes[4],
          0,
          'bmsVehicleIdentificationTimeout',
        ),
        bmsChargingParametersTimeout: decodeTwoBit(
          bytes[5],
          0,
          'bmsChargingParametersTimeout',
        ),
        bmsReadyTimeout: decodeTwoBit(bytes[5], 2, 'bmsReadyTimeout'),
        bmsStatusTimeout: decodeTwoBit(bytes[6], 0, 'bmsStatusTimeout'),
        bmsDemandTimeout: decodeTwoBit(bytes[6], 2, 'bmsDemandTimeout'),
        bmsStopTimeout: decodeTwoBit(bytes[6], 4, 'bmsStopTimeout'),
        bmsStatisticsTimeout: decodeTwoBit(bytes[7], 0, 'bmsStatisticsTimeout'),
        chargerOtherStatusBits: bytes[7] >> 2,
      }
    },
    encode: (message) => {
      integer(message.bmsOtherStatusBits, 'bmsOtherStatusBits', 0, 0x3f)
      integer(message.chargerOtherStatusBits, 'chargerOtherStatusBits', 0, 0x3f)
      return Buffer.concat([
        encodeTransactionHeader(message),
        Buffer.from([
          encodeTwoBits([
            [
              'chargerIdentification00Timeout',
              message.chargerIdentification00Timeout,
            ],
            [
              'chargerIdentificationAaTimeout',
              message.chargerIdentificationAaTimeout,
            ],
          ]),
          encodeTwoBits([
            [
              'chargerTimeSyncOrCapabilityTimeout',
              message.chargerTimeSyncOrCapabilityTimeout,
            ],
            ['chargerReadyTimeout', message.chargerReadyTimeout],
          ]),
          encodeTwoBits([
            ['chargerStatusTimeout', message.chargerStatusTimeout],
            ['chargerStopTimeout', message.chargerStopTimeout],
          ]),
          encodeTwoBits([
            ['chargerStatisticsTimeout', message.chargerStatisticsTimeout],
          ]) |
            (message.bmsOtherStatusBits << 2),
          encodeTwoBits([
            [
              'bmsVehicleIdentificationTimeout',
              message.bmsVehicleIdentificationTimeout,
            ],
          ]),
          encodeTwoBits([
            [
              'bmsChargingParametersTimeout',
              message.bmsChargingParametersTimeout,
            ],
            ['bmsReadyTimeout', message.bmsReadyTimeout],
          ]),
          encodeTwoBits([
            ['bmsStatusTimeout', message.bmsStatusTimeout],
            ['bmsDemandTimeout', message.bmsDemandTimeout],
            ['bmsStopTimeout', message.bmsStopTimeout],
          ]),
          encodeTwoBits([
            ['bmsStatisticsTimeout', message.bmsStatisticsTimeout],
          ]) |
            (message.chargerOtherStatusBits << 2),
        ]),
      ])
    },
  },
)

export const bmsStopCodec = exactBodyCodec<BmsStop>(MessageType.BMS_STOP, 28, {
  decode: (body) => {
    const reason = body[24]
    const faults = uint(body, 25, 2)
    const error = body[27]
    assertReserved(error, 0xf0, 'error.reserved')
    return {
      ...decodeTransactionHeader(body),
      socTargetReached: decodeTwoBit(reason, 0, 'socTargetReached'),
      totalVoltageTargetReached: decodeTwoBit(
        reason,
        2,
        'totalVoltageTargetReached',
      ),
      cellVoltageTargetReached: decodeTwoBit(
        reason,
        4,
        'cellVoltageTargetReached',
      ),
      chargerInitiatedStop: decodeTwoBit(reason, 6, 'chargerInitiatedStop'),
      insulationFault: decodeTwoBit(faults, 0, 'insulationFault'),
      outputConnectorOvertemperatureFault: decodeTwoBit(
        faults,
        2,
        'outputConnectorOvertemperatureFault',
      ),
      bmsOrConnectorOvertemperatureFault: decodeTwoBit(
        faults,
        4,
        'bmsOrConnectorOvertemperatureFault',
      ),
      chargingConnectorFault: decodeTwoBit(faults, 6, 'chargingConnectorFault'),
      batteryOvertemperatureFault: decodeTwoBit(
        faults,
        8,
        'batteryOvertemperatureFault',
      ),
      highVoltageRelayFault: decodeTwoBit(faults, 10, 'highVoltageRelayFault'),
      voltageDetectionPoint2Fault: decodeTwoBit(
        faults,
        12,
        'voltageDetectionPoint2Fault',
      ),
      otherFault: decodeTwoBit(faults, 14, 'otherFault'),
      overcurrentError: decodeTwoBit(error, 0, 'overcurrentError'),
      abnormalVoltageError: decodeTwoBit(error, 2, 'abnormalVoltageError'),
    }
  },
  encode: (message) =>
    Buffer.concat([
      encodeTransactionHeader(message),
      Buffer.from([
        encodeTwoBits([
          ['socTargetReached', message.socTargetReached],
          ['totalVoltageTargetReached', message.totalVoltageTargetReached],
          ['cellVoltageTargetReached', message.cellVoltageTargetReached],
          ['chargerInitiatedStop', message.chargerInitiatedStop],
        ]),
      ]),
      uintBytes(
        encodeTwoBits([
          ['insulationFault', message.insulationFault],
          [
            'outputConnectorOvertemperatureFault',
            message.outputConnectorOvertemperatureFault,
          ],
          [
            'bmsOrConnectorOvertemperatureFault',
            message.bmsOrConnectorOvertemperatureFault,
          ],
          ['chargingConnectorFault', message.chargingConnectorFault],
          ['batteryOvertemperatureFault', message.batteryOvertemperatureFault],
          ['highVoltageRelayFault', message.highVoltageRelayFault],
          ['voltageDetectionPoint2Fault', message.voltageDetectionPoint2Fault],
          ['otherFault', message.otherFault],
        ]),
        2,
        'faults',
      ),
      Buffer.from([
        encodeTwoBits([
          ['overcurrentError', message.overcurrentError],
          ['abnormalVoltageError', message.abnormalVoltageError],
        ]),
      ]),
    ]),
})

export const chargerStopCodec = exactBodyCodec<ChargerStop>(
  MessageType.CHARGER_STOP,
  28,
  {
    decode: (body) => {
      const reason = body[24]
      const faults = uint(body, 25, 2)
      const error = body[27]
      assertReserved(faults, 0xf000, 'faults.reserved')
      assertReserved(error, 0xf0, 'error.reserved')
      return {
        ...decodeTransactionHeader(body),
        conditionReached: decodeTwoBit(reason, 0, 'conditionReached'),
        manualStop: decodeTwoBit(reason, 2, 'manualStop'),
        faultStop: decodeTwoBit(reason, 4, 'faultStop'),
        bmsInitiatedStop: decodeTwoBit(reason, 6, 'bmsInitiatedStop'),
        chargerOvertemperatureFault: decodeTwoBit(
          faults,
          0,
          'chargerOvertemperatureFault',
        ),
        chargingConnectorFault: decodeTwoBit(
          faults,
          2,
          'chargingConnectorFault',
        ),
        chargerInternalOvertemperatureFault: decodeTwoBit(
          faults,
          4,
          'chargerInternalOvertemperatureFault',
        ),
        energyTransferFault: decodeTwoBit(faults, 6, 'energyTransferFault'),
        emergencyStopFault: decodeTwoBit(faults, 8, 'emergencyStopFault'),
        otherFault: decodeTwoBit(faults, 10, 'otherFault'),
        currentMismatchError: decodeTwoBit(error, 0, 'currentMismatchError'),
        abnormalVoltageError: decodeTwoBit(error, 2, 'abnormalVoltageError'),
      }
    },
    encode: (message) =>
      Buffer.concat([
        encodeTransactionHeader(message),
        Buffer.from([
          encodeTwoBits([
            ['conditionReached', message.conditionReached],
            ['manualStop', message.manualStop],
            ['faultStop', message.faultStop],
            ['bmsInitiatedStop', message.bmsInitiatedStop],
          ]),
        ]),
        uintBytes(
          encodeTwoBits([
            [
              'chargerOvertemperatureFault',
              message.chargerOvertemperatureFault,
            ],
            ['chargingConnectorFault', message.chargingConnectorFault],
            [
              'chargerInternalOvertemperatureFault',
              message.chargerInternalOvertemperatureFault,
            ],
            ['energyTransferFault', message.energyTransferFault],
            ['emergencyStopFault', message.emergencyStopFault],
            ['otherFault', message.otherFault],
          ]),
          2,
          'faults',
        ),
        Buffer.from([
          encodeTwoBits([
            ['currentMismatchError', message.currentMismatchError],
            ['abnormalVoltageError', message.abnormalVoltageError],
          ]),
        ]),
      ]),
  },
)

export const bmsDemandCodec = exactBodyCodec<BmsDemand>(
  MessageType.BMS_DEMAND,
  44,
  {
    decode: (body) => {
      const packedCell = uint(body, 33, 2)
      const maxCellVoltageHundredths = packedCell & 0x0fff
      const socPercent = body[35]
      const remainingMinutes = uint(body, 36, 2)
      const chargedMinutes = uint(body, 42, 2)
      integer(maxCellVoltageHundredths, 'maxCellVoltageHundredths', 0, 2400)
      integer(socPercent, 'socPercent', 0, 100)
      integer(remainingMinutes, 'remainingMinutes', 0, 600)
      integer(chargedMinutes, 'chargedMinutes', 0, 600)
      return {
        ...decodeTransactionHeader(body),
        requestedVoltageTenths: uint(body, 24, 2),
        requestedCurrentTenths: decodeCurrent(uint(body, 26, 2)),
        chargingMode: enumValue(body[28], [1, 2], 'chargingMode'),
        measuredVoltageTenths: uint(body, 29, 2),
        measuredCurrentTenths: decodeCurrent(uint(body, 31, 2)),
        maxCellVoltageHundredths,
        maxCellVoltageGroup: packedCell >> 12,
        socPercent,
        remainingMinutes,
        chargerOutputVoltageTenths: uint(body, 38, 2),
        chargerOutputCurrentTenths: decodeCurrent(uint(body, 40, 2)),
        chargedMinutes,
      }
    },
    encode: (message) => {
      assertEnum(message.chargingMode, [1, 2], 'chargingMode')
      integer(
        message.maxCellVoltageHundredths,
        'maxCellVoltageHundredths',
        0,
        2400,
      )
      integer(message.maxCellVoltageGroup, 'maxCellVoltageGroup', 0, 15)
      integer(message.socPercent, 'socPercent', 0, 100)
      integer(message.remainingMinutes, 'remainingMinutes', 0, 600)
      integer(message.chargedMinutes, 'chargedMinutes', 0, 600)
      return Buffer.concat([
        encodeTransactionHeader(message),
        uintBytes(message.requestedVoltageTenths, 2, 'requestedVoltageTenths'),
        encodeCurrent(message.requestedCurrentTenths, 'requestedCurrentTenths'),
        Buffer.from([message.chargingMode]),
        uintBytes(message.measuredVoltageTenths, 2, 'measuredVoltageTenths'),
        encodeCurrent(message.measuredCurrentTenths, 'measuredCurrentTenths'),
        uintBytes(
          message.maxCellVoltageHundredths |
            (message.maxCellVoltageGroup << 12),
          2,
          'maxCellVoltageAndGroup',
        ),
        Buffer.from([message.socPercent]),
        uintBytes(message.remainingMinutes, 2, 'remainingMinutes'),
        uintBytes(
          message.chargerOutputVoltageTenths,
          2,
          'chargerOutputVoltageTenths',
        ),
        encodeCurrent(
          message.chargerOutputCurrentTenths,
          'chargerOutputCurrentTenths',
        ),
        uintBytes(message.chargedMinutes, 2, 'chargedMinutes'),
      ])
    },
  },
)

export const bmsInformationCodec = exactBodyCodec<BmsInformation>(
  MessageType.BMS_INFORMATION,
  31,
  {
    decode: (body) => {
      const firstStatus = body[29]
      const secondStatus = body[30]
      const maxBatteryTemperatureCelsius = decodeTemperature(body[25])
      const minBatteryTemperatureCelsius = decodeTemperature(body[27])
      const maxTemperaturePoint = body[26] + 1
      const minTemperaturePoint = body[28] + 1
      integer(
        maxBatteryTemperatureCelsius,
        'maxBatteryTemperatureCelsius',
        -50,
        200,
      )
      integer(
        minBatteryTemperatureCelsius,
        'minBatteryTemperatureCelsius',
        -50,
        200,
      )
      integer(maxTemperaturePoint, 'maxTemperaturePoint', 1, 128)
      integer(minTemperaturePoint, 'minTemperaturePoint', 1, 128)
      assertReserved(secondStatus, 0xc0, 'status.reserved')
      return {
        ...decodeTransactionHeader(body),
        maxCellVoltageNumber: body[24] + 1,
        maxBatteryTemperatureCelsius,
        maxTemperaturePoint,
        minBatteryTemperatureCelsius,
        minTemperaturePoint,
        cellVoltageStatus: decodeTwoBit(firstStatus, 0, 'cellVoltageStatus'),
        socStatus: decodeTwoBit(firstStatus, 2, 'socStatus'),
        chargingOvercurrentStatus: decodeTwoBit(
          firstStatus,
          4,
          'chargingOvercurrentStatus',
        ),
        batteryOvertemperatureStatus: decodeTwoBit(
          firstStatus,
          6,
          'batteryOvertemperatureStatus',
        ),
        insulationStatus: decodeTwoBit(secondStatus, 0, 'insulationStatus'),
        outputConnectorStatus: decodeTwoBit(
          secondStatus,
          2,
          'outputConnectorStatus',
        ),
        chargingPermission: enumValue(
          (secondStatus >> 4) & 0x03,
          [0, 1],
          'chargingPermission',
        ),
      }
    },
    encode: (message) => {
      integer(message.maxCellVoltageNumber, 'maxCellVoltageNumber', 1, 256)
      integer(message.maxTemperaturePoint, 'maxTemperaturePoint', 1, 128)
      integer(message.minTemperaturePoint, 'minTemperaturePoint', 1, 128)
      assertEnum(message.chargingPermission, [0, 1], 'chargingPermission')
      return Buffer.concat([
        encodeTransactionHeader(message),
        Buffer.from([
          message.maxCellVoltageNumber - 1,
          encodeTemperature(
            message.maxBatteryTemperatureCelsius,
            'maxBatteryTemperatureCelsius',
            200,
          ),
          message.maxTemperaturePoint - 1,
          encodeTemperature(
            message.minBatteryTemperatureCelsius,
            'minBatteryTemperatureCelsius',
            200,
          ),
          message.minTemperaturePoint - 1,
          encodeTwoBits([
            ['cellVoltageStatus', message.cellVoltageStatus],
            ['socStatus', message.socStatus],
            ['chargingOvercurrentStatus', message.chargingOvercurrentStatus],
            [
              'batteryOvertemperatureStatus',
              message.batteryOvertemperatureStatus,
            ],
          ]),
          encodeTwoBits([
            ['insulationStatus', message.insulationStatus],
            ['outputConnectorStatus', message.outputConnectorStatus],
          ]) |
            (message.chargingPermission << 4),
        ]),
      ])
    },
  },
)
