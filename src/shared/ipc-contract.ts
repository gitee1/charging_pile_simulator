import { z } from 'zod'
import { MAX_CONFIGURED_PILES, TWO_WHEEL_STANDARD_GEAR_COUNT } from '../core/domain/pile-fields'
import { injectFaultCommandSchema } from '../core/domain/scenario-fault'

export const CONTRACT_VERSION = 'v1' as const
const id = z.string().trim().min(1).max(128).refine((v) => !/^(?:[A-Za-z]:|[\\/]|\.\.?$)|[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(v), 'path-like value is not allowed')
const pileId = z.string().regex(/^(?:\d{14}|\d{16})$/, 'pileId must be 14 or 16 digits')
const pileIds = z.array(pileId).min(1).max(MAX_CONFIGURED_PILES)
const gunId = z.string().regex(/^\d{2}$/, 'gunId must be 2 digits')
const pageSize = z.number().int().min(1).max(500).default(100)
const empty = () => z.object({}).strict()
const list = z.object({ pageSize, cursor: z.string().min(1).max(256).optional() }).strict()

export const bootstrapRequestSchema = empty()
export const getSnapshotRequestSchema = empty()
export const subscribeRequestSchema = empty()
export const unsubscribeRequestSchema = z.object({ subscriptionId: id }).strict()
export const pileListRequestSchema = list
export const pileGetRequestSchema = z.object({ pileId }).strict()
export const pileCreateRequestSchema = z.object({ config: z.record(z.string(), z.unknown()) }).strict()
export const pileCopyRequestSchema = z.object({ pileId, name: z.string().trim().min(1).max(128) }).strict()
export const pileUpdateRequestSchema = z.object({ pileId, config: z.record(z.string(), z.unknown()) }).strict()
export const pileDeleteRequestSchema = z.object({ pileId }).strict()
export const pileReorderRequestSchema = z.object({ pileIds }).strict().superRefine((value, context) => {
  if (new Set(value.pileIds).size !== value.pileIds.length) context.addIssue({ code: 'custom', path: ['pileIds'], message: 'pileIds must be unique' })
})
export const configurationImportJsonRequestSchema = z.object({ kind: z.literal('configuration'), format: z.literal('json'), confirm: z.boolean().optional() }).strict()
export const configurationImportCsvRequestSchema = z.object({ kind: z.literal('configuration'), format: z.literal('csv'), confirm: z.boolean().optional() }).strict()
export const exportRequestSchema = z.object({ kind: z.enum(['configuration', 'logs', 'test-bundle', 'approved-bundle']), redactSensitive: z.boolean() }).strict()
export const configurationExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('configuration') })
export const batchStartRequestSchema = z.object({ pileIds }).strict()
export const batchStopRequestSchema = z.object({ pileIds }).strict()
export const pileDisconnectRequestSchema = z.object({ pileId }).strict()
export const pileRecoverRequestSchema = z.object({ pileId }).strict()
export const pileRestartRequestSchema = z.object({ pileId }).strict()
const gunAction = () => z.object({ pileId, gunId }).strict()
export const takeRequestSchema = gunAction()
export const returnRequestSchema = gunAction()
export const plugRequestSchema = gunAction()
export const unplugRequestSchema = gunAction()
export const startByCardRequestSchema = z.object({ pileId, gunId, card: z.string().regex(/^(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{16})$/, 'card must be 8 or 16 HEX characters') }).strict()
export const startByVinRequestSchema = z.object({ pileId, gunId, vin: z.string().regex(/^[\x20-\x7e]{17}$/, 'vin must be 17 printable ASCII characters') }).strict()
export const localStartRequestSchema = gunAction()
export const setTwoWheelGearRequestSchema = gunAction().extend({ gear: z.number().int().min(1).max(TWO_WHEEL_STANDARD_GEAR_COUNT) })
export const localStopRequestSchema = gunAction()
export const emergencyStopRequestSchema = gunAction()
export const resetRequestSchema = gunAction()
export const deviceFaultRequestSchema = z.object({ pileId, gunId, fault: z.enum(['device', 'module', 'temperature', 'lock']) }).strict()
export const clearFaultRequestSchema = gunAction()
export const bmsReadyRequestSchema = gunAction()
export const bmsAbnormalRequestSchema = z.object({ pileId, gunId, reason: z.enum(['bms-timeout', 'charging-abort']) }).strict()
export const scenarioListRequestSchema = z.object({ pileId: pileId.optional(), pageSize, cursor: z.string().min(1).max(256).optional() }).strict()
export const scenarioSaveRequestSchema = z.object({ scenarioId: id.optional(), scenario: z.record(z.string(), z.unknown()) }).strict()
export const scenarioLoadRequestSchema = z.object({ scenarioId: id }).strict()
export const scenarioDeleteRequestSchema = z.object({ scenarioId: id }).strict()
export const scenarioApplyRequestSchema = z.object({ pileId, gunId, pileType: z.enum(['AC', 'DC']), scenarioId: id, scope: z.enum(['current-gun', 'all-same-type']) }).strict()
export const pauseScenarioRequestSchema = z.object({ pileId }).strict()
export const resumeScenarioRequestSchema = z.object({ pileId }).strict()
export const nextStageRequestSchema = z.object({ pileId, gunId }).strict()
export const injectFaultRequestSchema = injectFaultCommandSchema.superRefine(({ scope }, context) => {
  if (!/^(?:\d{14}|\d{16})$/.test(scope.target.pileId)) context.addIssue({ code: 'custom', path: ['scope', 'target', 'pileId'], message: 'pileId must be 14 or 16 digits' })
  if (!/^\d{2}$/.test(scope.target.gunId)) context.addIssue({ code: 'custom', path: ['scope', 'target', 'gunId'], message: 'gunId must be 2 digits' })
})
export const billingPresetListRequestSchema = list
export const billingPresetCreateRequestSchema = z.object({ preset: z.record(z.string(), z.unknown()) }).strict()
export const billingPresetUpdateRequestSchema = z.object({ presetId: id, preset: z.record(z.string(), z.unknown()) }).strict()
export const billingPresetDeleteRequestSchema = z.object({ presetId: id }).strict()
export const billingPresetImportRequestSchema = z.object({ kind: z.literal('billing-presets'), format: z.enum(['json', 'csv']) }).strict()
export const effectiveBillingQueryRequestSchema = z.object({ pileId }).strict()
export const platformQueryRequestSchema = z.object({ pileId }).strict()
export const ORDER_STATUSES = ['active', 'pending', 'confirmed', 'illegal', 'exhausted', 'zero-energy'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export interface OrderListItem {
  readonly orderId: string
  readonly pileId: string
  readonly pileCode: string
  readonly pileName: string
  readonly gunCode: string
  readonly gunName: string
  readonly protocolFamily: 'V16' | 'TWO_WHEEL'
  readonly status: OrderStatus
  readonly createdAt: number
  readonly startAt?: number
  readonly endAt?: number
  readonly energyKwh: string
  readonly amountYuan: string
  readonly modelCode: string
  readonly clockOffsetMs: number
  readonly retryCount: number
  readonly resendDisabledReason?: string
}

export interface OrderListPage {
  readonly items: OrderListItem[]
  readonly total: number
  readonly page: number
}

const timestampFilter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const orderListRequestSchema = list.extend({
  page: z.number().int().min(1).optional(),
  keyword: z.string().trim().max(128).optional(),
  pileKeyword: z.string().trim().max(128).optional(),
  gunKeyword: z.string().trim().max(128).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  from: timestampFilter.optional(),
  to: timestampFilter.optional(),
  resendable: z.boolean().optional(),
}).refine(({ from, to }) => from === undefined || to === undefined || from <= to, {
  path: ['from'], message: 'from must not exceed to',
})
export const orderQueryRequestSchema = z.object({ orderId: id, pileId: pileId.optional() }).strict()
export const manualResendRequestSchema = orderQueryRequestSchema
export const logQueryRequestSchema = z.object({ pageSize, cursor: z.string().min(1).max(256).optional(), pileId: pileId.optional(), gunId: gunId.optional(), type: z.number().int().min(0).max(0xff).optional(), direction: z.enum(['in', 'out']).optional(), error: z.boolean().optional(), from: timestampFilter.optional(), to: timestampFilter.optional(), keyword: z.string().max(128).optional() }).strict().superRefine((value, context) => { if (value.from !== undefined && value.to !== undefined && value.from > value.to) context.addIssue({ code: 'custom', path: ['from'], message: 'from must not exceed to' }) })
export const retentionUpdateRequestSchema = z.object({ days: z.number().int().min(1).max(365) }).strict()
export const retentionStatusRequestSchema = empty()
export const testClockOffsetGetRequestSchema = empty()
export const testClockOffsetUpdateRequestSchema = z.object({ offsetMs: z.number().int().min(-31536000000).max(31536000000) }).strict()
export const testBundleExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('test-bundle') })
export const approvedBundleExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('approved-bundle') })
export const logExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('logs') })

export const OPERATION_SCHEMAS = {
  setTwoWheelGear: setTwoWheelGearRequestSchema,
  bootstrap: bootstrapRequestSchema, getSnapshot: getSnapshotRequestSchema, subscribe: subscribeRequestSchema, unsubscribe: unsubscribeRequestSchema,
  pileList: pileListRequestSchema, pileGet: pileGetRequestSchema, pileCreate: pileCreateRequestSchema, pileCopy: pileCopyRequestSchema, pileUpdate: pileUpdateRequestSchema, pileDelete: pileDeleteRequestSchema, pileReorder: pileReorderRequestSchema,
  configurationImportJson: configurationImportJsonRequestSchema, configurationImportCsv: configurationImportCsvRequestSchema, configurationExport: configurationExportRequestSchema, batchStart: batchStartRequestSchema, batchStop: batchStopRequestSchema, pileDisconnect: pileDisconnectRequestSchema, pileRecover: pileRecoverRequestSchema, pileRestart: pileRestartRequestSchema,
  take: takeRequestSchema, return: returnRequestSchema, plug: plugRequestSchema, unplug: unplugRequestSchema, startByCard: startByCardRequestSchema, startByVin: startByVinRequestSchema, localStart: localStartRequestSchema, localStop: localStopRequestSchema, emergencyStop: emergencyStopRequestSchema, reset: resetRequestSchema, deviceFault: deviceFaultRequestSchema, clearFault: clearFaultRequestSchema, bmsReady: bmsReadyRequestSchema, bmsAbnormal: bmsAbnormalRequestSchema,
  scenarioList: scenarioListRequestSchema, scenarioSave: scenarioSaveRequestSchema, scenarioLoad: scenarioLoadRequestSchema, scenarioDelete: scenarioDeleteRequestSchema, scenarioApply: scenarioApplyRequestSchema, pauseScenario: pauseScenarioRequestSchema, resumeScenario: resumeScenarioRequestSchema, nextStage: nextStageRequestSchema, injectFault: injectFaultRequestSchema,
  billingPresetList: billingPresetListRequestSchema, billingPresetCreate: billingPresetCreateRequestSchema, billingPresetUpdate: billingPresetUpdateRequestSchema, billingPresetDelete: billingPresetDeleteRequestSchema, billingPresetImport: billingPresetImportRequestSchema, effectiveBillingQuery: effectiveBillingQueryRequestSchema, platformQuery: platformQueryRequestSchema, orderList: orderListRequestSchema, orderQuery: orderQueryRequestSchema, manualResend: manualResendRequestSchema,
  logQuery: logQueryRequestSchema, retentionUpdate: retentionUpdateRequestSchema, retentionStatus: retentionStatusRequestSchema, testClockOffsetGet: testClockOffsetGetRequestSchema, testClockOffsetUpdate: testClockOffsetUpdateRequestSchema, testBundleExport: testBundleExportRequestSchema, approvedBundleExport: approvedBundleExportRequestSchema, logExport: logExportRequestSchema,
} as const

export type Operation = keyof typeof OPERATION_SCHEMAS
export type RequestOf<O extends Operation> = z.infer<(typeof OPERATION_SCHEMAS)[O]>
export type JsonSafe = string | number | boolean | null | JsonSafe[] | { [key: string]: JsonSafe }
export type JsonSafeOf<T> = [T] extends [never] ? never : unknown extends T ? JsonSafe : T extends bigint ? string : T extends Date ? string : T extends Uint8Array ? string : T extends readonly (infer U)[] ? JsonSafeOf<U>[] : T extends object ? { [K in keyof T]: JsonSafeOf<T[K]> } : T extends undefined ? never : T
export type OperationResponseMap = { [O in Operation]: JsonSafeOf<RequestOf<O>> }
export type OperationResult<T> = { contractVersion: typeof CONTRACT_VERSION; operation: string; ok: true; value: T } | { contractVersion: typeof CONTRACT_VERSION; operation: string; ok: false; error: { code: string; message: string; details?: JsonSafe } }

export function successResult<T>(operation: string, value: T): OperationResult<JsonSafeOf<T>> {
  return { contractVersion: CONTRACT_VERSION, operation, ok: true, value: serializeDto(value) as JsonSafeOf<T> }
}

export function errorResult(operation: string, code: string, message: string, details?: unknown): OperationResult<never> {
  if (details === undefined) return { contractVersion: CONTRACT_VERSION, operation, ok: false, error: { code, message } }
  try { return { contractVersion: CONTRACT_VERSION, operation, ok: false, error: { code, message, details: serializeDto(details) } } } catch { return { contractVersion: CONTRACT_VERSION, operation, ok: false, error: { code, message, details: { code: 'UNSERIALIZABLE_DETAILS' } } } }
}

export function parseRequest<O extends Operation>(operation: O, input: unknown): OperationResult<OperationResponseMap[O]> {
  const schema = OPERATION_SCHEMAS[operation]
  if (!schema) return errorResult(String(operation), 'INVALID_OPERATION', 'Unknown IPC operation')
  const parsed = schema.safeParse(input)
  try { return parsed.success ? successResult<RequestOf<O>>(operation, parsed.data as RequestOf<O>) as OperationResult<OperationResponseMap[O]> : errorResult(operation, 'INVALID_REQUEST', parsed.error.message) as OperationResult<OperationResponseMap[O]> } catch (error) { return errorResult(operation, 'INVALID_REQUEST', error instanceof Error ? error.message : 'Invalid request') as OperationResult<OperationResponseMap[O]> }
}

export function serializeDto(value: unknown, seen = new WeakSet<object>(), depth = 0, budget = { count: 0 }): JsonSafe {
  if (depth > 64 || ++budget.count > 10000) throw new TypeError('DTO exceeds serialization limits')
  if (typeof value === 'bigint') return value.toString(10)
  if (value instanceof Date) { if (Number.isNaN(value.getTime())) throw new TypeError('DTO contains invalid Date'); return value.toISOString() }
  const bufferConstructor = (globalThis as { Buffer?: { isBuffer(value: unknown): value is { toString(encoding: string): string } } }).Buffer
  if (bufferConstructor?.isBuffer(value)) return value.toString('hex')
  if (value instanceof Uint8Array) return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')
  if (Array.isArray(value)) { if (seen.has(value)) throw new TypeError('DTO contains cycle'); seen.add(value); const result: JsonSafe[] = []; for (let index = 0; index < value.length; index++) { if (!(index in value)) throw new TypeError('DTO contains sparse array'); result.push(serializeDto(value[index], seen, depth + 1, budget)) } seen.delete(value); return result }
  if (value && typeof value === 'object') {
    if (seen.has(value)) throw new TypeError('DTO contains cycle'); if (Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError('DTO must be a plain object'); seen.add(value); const result = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serializeDto(v, seen, depth + 1, budget)])); seen.delete(value); return result
  }
  if (value === undefined) throw new TypeError('DTO contains undefined')
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('DTO contains non-finite number')
  if (typeof value === 'string') {
    if (isPathLikeDtoString(value)) throw new TypeError('DTO contains path-like string')
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  throw new TypeError('DTO contains non-serializable value')
}

function isPathLikeDtoString(value: string): boolean {
  return /^(?:[A-Za-z]:|[\\/])/.test(value) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(value)
}
