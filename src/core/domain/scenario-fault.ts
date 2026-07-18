import { z } from 'zod'

import type { StopReason } from '../protocol/messages'
import type { GUN_STOP_REASON, GunFault } from './gun-machine'
import type { STARTUP_STOP_REASON, StartupFailure } from './start-policy'

type ExactUnion<Expected, Actual> =
  [Expected] extends [Actual]
    ? [Actual] extends [Expected] ? true : false
    : false

const exactValues = <Expected>() =>
  <const Values extends readonly Expected[]>(
    values: ExactUnion<Expected, Values[number]> extends true ? Values : never,
  ): Values => values

export const STARTUP_FAILURE_REASONS = exactValues<StartupFailure>()([
  'unplugged',
  'offline',
  'device-fault',
  'module-fault',
  'emergency-stop',
  'no-billing-model',
  'already-charging',
  'bms-not-ready',
  'temperature',
  'battery-reversed',
  'electronic-lock',
  'contactor',
  'insulation',
  'bms-handshake-timeout',
  'bms-identification-timeout',
  'bms-parameters-timeout',
  'bms-ready-timeout',
  'bms-status-timeout',
  'bms-demand-timeout',
  'bms-information-timeout',
  'other',
] as const satisfies readonly StartupFailure[])

export const GUN_FAULT_REASONS = exactValues<GunFault>()([
  'device-fault',
  'module-fault',
  'temperature',
  'electronic-lock',
] as const satisfies readonly GunFault[])

type BmsAbortReason = Extract<StartupFailure, `bms-${string}-timeout`>

export const BMS_ABORT_REASONS = exactValues<BmsAbortReason>()([
  'bms-handshake-timeout',
  'bms-identification-timeout',
  'bms-parameters-timeout',
  'bms-ready-timeout',
  'bms-status-timeout',
  'bms-demand-timeout',
  'bms-information-timeout',
] as const satisfies readonly BmsAbortReason[])

type BmsStartFailureReason = Extract<
  StartupFailure,
  'bms-not-ready' | `bms-${string}-timeout`
>

export const BMS_START_FAILURE_REASONS = exactValues<BmsStartFailureReason>()([
  'bms-not-ready',
  ...BMS_ABORT_REASONS,
] as const satisfies readonly BmsStartFailureReason[])

export const CHARGING_ABORT_REASONS = exactValues<
  GunFault | 'emergency-stop' | BmsAbortReason
>()([
  ...GUN_FAULT_REASONS,
  'emergency-stop',
  ...BMS_ABORT_REASONS,
] as const satisfies readonly (GunFault | 'emergency-stop' | BmsAbortReason)[])

const bmsFaultReasons = new Set<string>(BMS_START_FAILURE_REASONS)

type SelectableStopReason =
  | (typeof GUN_STOP_REASON)[keyof typeof GUN_STOP_REASON]
  | (typeof STARTUP_STOP_REASON)[keyof typeof STARTUP_STOP_REASON]

export const PROTOCOL_STOP_REASONS = exactValues<SelectableStopReason>()([
  0x40, 0x41, 0x42, 0x43, 0x44, 0x45,
  0x4a, 0x4b, 0x4f, 0x50, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57,
  0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x65,
  0x6a, 0x6b, 0x71, 0x72, 0x74, 0x77, 0x83,
] as const satisfies readonly StopReason[])

const UINT32_MAX = 0xffff_ffffn

function isProtocolDecimal(value: number): boolean {
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(String(value))
  if (!match) return false
  const integer = BigInt(match[1]) * 10_000n
  const fraction = BigInt((match[2] ?? '').padEnd(4, '0') || '0')
  return integer + fraction <= UINT32_MAX
}

const boundedInteger = (maximum: number) => z.number().int().min(0).max(maximum)
const protocolDecimal = z.number().finite().nonnegative().max(429_496.7295).refine(
  isProtocolDecimal,
  'Value must have at most four decimal places',
)
const protocolUint32Text = z.string().superRefine((value, context) => {
  if (!/^\d+$/.test(value)) {
    context.addIssue({ code: 'custom', message: 'Value must be a decimal integer' })
    return
  }
  if (BigInt(value) > UINT32_MAX)
    context.addIssue({ code: 'custom', message: 'Value must fit an unsigned 32-bit integer' })
})

const periodBucketSchema = z.object({
  energyTenThousandths: protocolUint32Text,
  amountTenThousandths: protocolUint32Text,
}).strict()

const periodBucketsSchema = z.object({
  sharp: periodBucketSchema.optional(),
  peak: periodBucketSchema.optional(),
  flat: periodBucketSchema.optional(),
  valley: periodBucketSchema.optional(),
}).strict()

const crcCorruptionFaultSchema = z.object({ type: z.literal('CRC_CORRUPTION') }).strict()
const splitWriteFaultSchema = z.object({
  type: z.literal('SPLIT_WRITE'),
  parts: z.number().int().min(2).max(64),
}).strict()
const mergeFrameFaultSchema = z.object({ type: z.literal('MERGE_FRAME') }).strict()
const omitHeartbeatFaultSchema = z.object({ type: z.literal('OMIT_HEARTBEAT') }).strict()
const platformResponseDelayFaultSchema = z.object({
  type: z.literal('PLATFORM_RESPONSE_DELAY'),
  delayMs: boundedInteger(300_000),
}).strict()

const transportFaultSchemas = [
  crcCorruptionFaultSchema,
  splitWriteFaultSchema,
  mergeFrameFaultSchema,
  omitHeartbeatFaultSchema,
  platformResponseDelayFaultSchema,
] as const

export const transportFaultSchema = z.discriminatedUnion('type', transportFaultSchemas)
export type TransportFault = z.infer<typeof transportFaultSchema>
export const TRANSPORT_FAULT_TYPES = exactValues<TransportFault['type']>()(
  (transportFaultSchemas.map((schema) => schema.shape.type.value) satisfies
    readonly TransportFault['type'][]),
)

export const scenarioFaultSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('START_FAILURE'),
    timing: z.enum(['IMMEDIATE', 'NEXT_STAGE']),
    reason: z.enum([...STARTUP_FAILURE_REASONS, 'number-mismatch']).optional(),
  }).strict(),
  z.object({
    type: z.literal('CHARGING_ABORT'),
    reason: z.enum(CHARGING_ABORT_REASONS),
  }).strict(),
  z.object({ type: z.literal('EMERGENCY_STOP') }).strict(),
  z.object({ type: z.literal('BMS_TIMEOUT'), durationMs: boundedInteger(300_000) }).strict(),
  crcCorruptionFaultSchema,
  splitWriteFaultSchema,
  mergeFrameFaultSchema,
  omitHeartbeatFaultSchema,
  platformResponseDelayFaultSchema,
  z.object({ type: z.literal('BILL_DELAY'), delayMs: boundedInteger(86_400_000) }).strict(),
  z.object({ type: z.literal('DUPLICATE_BILL') }).strict(),
  z.object({ type: z.literal('WRONG_TRANSACTION_ID'), value: z.string().regex(/^\d{32}$/) }).strict(),
  z.object({ type: z.literal('WRONG_STOP_REASON'), value: z.union(PROTOCOL_STOP_REASONS.map((value) => z.literal(value))) }).strict(),
  z.object({
    type: z.literal('ILLEGAL_PERIOD_TOTALS'),
    energyKwh: protocolDecimal,
    amount: protocolDecimal,
    buckets: periodBucketsSchema.optional(),
  }).strict(),
])

const scenarioTargetSchema = z.object({
  pileId: z.string().refine((value) => value.trim().length > 0, 'Pile ID must not be blank'),
  gunId: z.string().refine((value) => value.trim().length > 0, 'Gun ID must not be blank'),
  pileType: z.enum(['AC', 'DC']),
}).strict()

export const scenarioScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('CURRENT_GUN'), target: scenarioTargetSchema }).strict(),
  z.object({ kind: z.literal('ALL_SAME_TYPE'), target: scenarioTargetSchema }).strict(),
])

export const injectFaultCommandSchema = z.object({
  scope: scenarioScopeSchema,
  fault: scenarioFaultSchema,
}).strict().superRefine(({ scope, fault }, context) => {
  if (scope.target.pileType !== 'AC') return
  const isBmsFault = fault.type === 'BMS_TIMEOUT' ||
    (fault.type === 'CHARGING_ABORT' && bmsFaultReasons.has(fault.reason)) ||
    (fault.type === 'START_FAILURE' && fault.reason !== undefined &&
      bmsFaultReasons.has(fault.reason))
  if (isBmsFault) {
    context.addIssue({
      code: 'custom',
      path: ['fault'],
      message: 'BMS faults require a DC target',
    })
  }
})

export type ScenarioFault = z.infer<typeof scenarioFaultSchema>
export type ScenarioScope = z.infer<typeof scenarioScopeSchema>
export type ScenarioTarget = ScenarioScope['target']
export type InjectFaultCommand = z.infer<typeof injectFaultCommandSchema>
