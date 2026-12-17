import { z } from 'zod'

export const STARTUP_FAILURE_REASONS = [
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
] as const
type StartupFailure = typeof STARTUP_FAILURE_REASONS[number]

export const GUN_FAULT_REASONS = [
  'device-fault',
  'module-fault',
  'temperature',
  'electronic-lock',
] as const
type GunFault = typeof GUN_FAULT_REASONS[number]

type BmsAbortReason = Extract<StartupFailure, `bms-${string}-timeout`>

export const BMS_ABORT_REASONS = [
  'bms-handshake-timeout',
  'bms-identification-timeout',
  'bms-parameters-timeout',
  'bms-ready-timeout',
  'bms-status-timeout',
  'bms-demand-timeout',
  'bms-information-timeout',
] as const satisfies readonly BmsAbortReason[]

type BmsStartFailureReason = Extract<
  StartupFailure,
  'bms-not-ready' | `bms-${string}-timeout`
>

export const BMS_START_FAILURE_REASONS = [
  'bms-not-ready',
  ...BMS_ABORT_REASONS,
] as const satisfies readonly BmsStartFailureReason[]

export const CHARGING_ABORT_REASONS = [
  ...GUN_FAULT_REASONS,
  'emergency-stop',
  ...BMS_ABORT_REASONS,
] as const satisfies readonly (GunFault | 'emergency-stop' | BmsAbortReason)[]

const bmsFaultReasons = new Set<string>(BMS_START_FAILURE_REASONS)

export const PROTOCOL_STOP_REASONS = [
  0x40, 0x41, 0x42, 0x43, 0x44, 0x45,
  0x4a, 0x4b, 0x4f, 0x50, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57,
  0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x65,
  0x6a, 0x6b, 0x71, 0x72, 0x74, 0x77, 0x83,
] as const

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
export const TRANSPORT_WRITE_ROLES = ['ACTIVE', 'RESPONSE'] as const
export type TransportWriteRole = typeof TRANSPORT_WRITE_ROLES[number]

export const OMIT_FRAME_TARGETS: readonly {
  readonly role: TransportWriteRole
  readonly messageType: number
  readonly label: string
  readonly pileTypes?: readonly ('AC' | 'DC')[]
}[] = [
  { role: 'ACTIVE', messageType: 0x03, label: '心跳请求' },
  { role: 'ACTIVE', messageType: 0x05, label: '计费模型校验请求' },
  { role: 'ACTIVE', messageType: 0x09, label: '计费模型请求' },
  { role: 'ACTIVE', messageType: 0x13, label: '实时数据上报' },
  { role: 'RESPONSE', messageType: 0x13, label: '实时数据应答' },
  { role: 'ACTIVE', messageType: 0x15, label: 'BMS 握手', pileTypes: ['DC'] },
  { role: 'ACTIVE', messageType: 0x17, label: 'BMS 参数', pileTypes: ['DC'] },
  { role: 'ACTIVE', messageType: 0x19, label: 'BMS 充电结束', pileTypes: ['DC'] },
  { role: 'ACTIVE', messageType: 0x21, label: '充电机停止' },
  { role: 'ACTIVE', messageType: 0x23, label: 'BMS 需求', pileTypes: ['DC'] },
  { role: 'ACTIVE', messageType: 0x25, label: 'BMS 信息', pileTypes: ['DC'] },
  { role: 'ACTIVE', messageType: 0x31, label: '桩启动请求' },
  { role: 'ACTIVE', messageType: 0x3b, label: '交易记录' },
  { role: 'ACTIVE', messageType: 0x01, label: '登录请求' },
  { role: 'RESPONSE', messageType: 0x33, label: '远程启动应答' },
  { role: 'RESPONSE', messageType: 0x35, label: '远程停止应答' },
  { role: 'RESPONSE', messageType: 0x41, label: '余额变更应答' },
  { role: 'RESPONSE', messageType: 0x51, label: '工作参数应答' },
  { role: 'RESPONSE', messageType: 0x55, label: '时间设置应答' },
  { role: 'RESPONSE', messageType: 0x57, label: '计费模型设置应答' },
]

const omitFrameFaultSchema = z.object({
  type: z.literal('OMIT_FRAME'),
  role: z.enum(TRANSPORT_WRITE_ROLES),
  messageType: z.number().int().min(1).max(0xff),
}).strict()
const platformResponseDelayFaultSchema = z.object({
  type: z.literal('PLATFORM_RESPONSE_DELAY'),
  delayMs: boundedInteger(300_000),
}).strict()

const transportFaultSchemas = [
  crcCorruptionFaultSchema,
  splitWriteFaultSchema,
  mergeFrameFaultSchema,
  omitFrameFaultSchema,
  platformResponseDelayFaultSchema,
] as const

const transportFaultUnion = z.discriminatedUnion('type', transportFaultSchemas)
export const transportFaultSchema = transportFaultUnion.superRefine((fault, context) => {
  if (fault.type === 'OMIT_FRAME' && !OMIT_FRAME_TARGETS.some((target) =>
    target.role === fault.role && target.messageType === fault.messageType)) {
    context.addIssue({ code: 'custom', path: ['messageType'], message: 'Unsupported outbound frame target' })
  }
})
export type TransportFault = z.infer<typeof transportFaultSchema>
export const TRANSPORT_FAULT_TYPES = transportFaultSchemas.map((schema) => schema.shape.type.value) as readonly TransportFault['type'][]

const scenarioFaultUnion = z.discriminatedUnion('type', [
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
  omitFrameFaultSchema,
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
export const scenarioFaultSchema = scenarioFaultUnion.superRefine((fault, context) => {
  if (fault.type === 'OMIT_FRAME' && !OMIT_FRAME_TARGETS.some((target) =>
    target.role === fault.role && target.messageType === fault.messageType)) {
    context.addIssue({ code: 'custom', path: ['messageType'], message: 'Unsupported outbound frame target' })
  }
})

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
  if (fault.type === 'OMIT_FRAME') {
    const target = OMIT_FRAME_TARGETS.find((candidate) =>
      candidate.role === fault.role && candidate.messageType === fault.messageType)
    if (target?.pileTypes && !target.pileTypes.some((pileType) => pileType === scope.target.pileType)) {
      context.addIssue({ code: 'custom', path: ['fault'], message: 'Frame target is unavailable for this pile type' })
    }
  }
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
