import { Buffer } from 'node:buffer'

import { readUIntLE, writeUIntLE } from '../bytes'
import {
  assertBodyLength,
  createLossPercent,
  createModelCode,
  createPileCode,
  createRawRate,
  decodeField,
  invalidField,
  type BillingModelBody,
  type PeriodValue,
} from '../message-types'
import { decodeBcdField, encodeBcdField } from './codec-helpers'

export const MODEL_BODY_LENGTH = 90

const RATE_FIELDS = [
  'sharpElectricityRate',
  'sharpServiceRate',
  'peakElectricityRate',
  'peakServiceRate',
  'flatElectricityRate',
  'flatServiceRate',
  'valleyElectricityRate',
  'valleyServiceRate',
] as const

function isPeriodValue(value: number): value is PeriodValue {
  return Number.isInteger(value) && value >= 0 && value <= 3
}

export function decodeBillingModelBody(body: Buffer): BillingModelBody {
  assertBodyLength(body, MODEL_BODY_LENGTH)
  const periods = Array.from(body.subarray(42, 90))
  if (!periods.every(isPeriodValue)) {
    invalidField('periods', periods)
  }

  const rates = RATE_FIELDS.map((field, index) =>
    decodeField(field, () =>
      createRawRate(readUIntLE(body, 9 + index * 4, 4), field),
    ),
  )

  return {
    pileCode: decodeBcdField(body, 0, 7, 'pileCode', createPileCode),
    modelCode: decodeBcdField(body, 7, 2, 'modelCode', createModelCode),
    sharpElectricityRate: rates[0],
    sharpServiceRate: rates[1],
    peakElectricityRate: rates[2],
    peakServiceRate: rates[3],
    flatElectricityRate: rates[4],
    flatServiceRate: rates[5],
    valleyElectricityRate: rates[6],
    valleyServiceRate: rates[7],
    lossPercent: createLossPercent(body[41]),
    periods,
  }
}

export function encodeBillingModelBody(message: BillingModelBody): Buffer {
  if (message.periods.length !== 48 || !message.periods.every(isPeriodValue)) {
    invalidField('periods', message.periods)
  }

  const lossPercent = createLossPercent(message.lossPercent)
  const rates = RATE_FIELDS.map((field) =>
    decodeField(field, () =>
      writeUIntLE(createRawRate(message[field], field), 4),
    ),
  )
  return Buffer.concat([
    encodeBcdField(createPileCode(message.pileCode), 7, 'pileCode'),
    encodeBcdField(createModelCode(message.modelCode), 2, 'modelCode'),
    ...rates,
    Buffer.from([lossPercent]),
    Buffer.from(message.periods),
  ])
}
