import { z } from 'zod'

export const CONTRACT_VERSION = 'v1' as const
const id = z.string().trim().min(1).max(128).refine((v) => !/^(?:[A-Za-z]:|[\\/]|\.\.?$)|[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(v), 'path-like value is not allowed')
const pileId = z.string().regex(/^\d{14}$/, 'pileId must be 14 digits')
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
export const configurationImportJsonRequestSchema = z.object({ kind: z.literal('configuration'), format: z.literal('json') }).strict()
export const configurationImportCsvRequestSchema = z.object({ kind: z.literal('configuration'), format: z.literal('csv') }).strict()
export const exportRequestSchema = z.object({ kind: z.enum(['configuration', 'logs', 'test-bundle']), redactSensitive: z.boolean() }).strict()
export const configurationExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('configuration') })
export const batchStartRequestSchema = z.object({ pileIds: z.array(pileId).min(1).max(10) }).strict()
export const batchStopRequestSchema = z.object({ pileIds: z.array(pileId).min(1).max(10) }).strict()
export const pileDisconnectRequestSchema = z.object({ pileId }).strict()
export const pileRecoverRequestSchema = z.object({ pileId }).strict()
export const pileRestartRequestSchema = z.object({ pileId }).strict()
const gunAction = () => z.object({ pileId, gunId }).strict()
export const takeRequestSchema = gunAction()
export const returnRequestSchema = gunAction()
export const plugRequestSchema = gunAction()
export const unplugRequestSchema = gunAction()
export const startByCardRequestSchema = z.object({ pileId, gunId, card: id }).strict()
export const startByVinRequestSchema = z.object({ pileId, gunId, vin: id }).strict()
export const localStopRequestSchema = gunAction()
export const emergencyStopRequestSchema = gunAction()
export const resetRequestSchema = gunAction()
export const deviceFaultRequestSchema = z.object({ pileId, gunId, fault: z.enum(['module', 'temperature', 'lock', 'bms-timeout']) }).strict()
export const clearFaultRequestSchema = gunAction()
export const bmsReadyRequestSchema = gunAction()
export const bmsAbnormalRequestSchema = z.object({ pileId, gunId, reason: z.enum(['bms-timeout', 'charging-abort']) }).strict()
export const scenarioListRequestSchema = z.object({ pileId: pileId.optional(), pageSize, cursor: z.string().min(1).max(256).optional() }).strict()
export const scenarioSaveRequestSchema = z.object({ scenarioId: id.optional(), scenario: z.record(z.string(), z.unknown()) }).strict()
export const scenarioLoadRequestSchema = z.object({ scenarioId: id }).strict()
export const scenarioDeleteRequestSchema = z.object({ scenarioId: id }).strict()
export const scenarioApplyRequestSchema = z.object({ pileId, scenarioId: id }).strict()
export const pauseScenarioRequestSchema = z.object({ pileId }).strict()
export const resumeScenarioRequestSchema = z.object({ pileId }).strict()
export const nextStageRequestSchema = z.object({ pileId, gunId }).strict()
export const injectFaultRequestSchema = z.object({ pileId, gunId, fault: id, parameters: z.record(z.string(), z.unknown()).optional() }).strict()
export const billingPresetListRequestSchema = list
export const billingPresetCreateRequestSchema = z.object({ preset: z.record(z.string(), z.unknown()) }).strict()
export const billingPresetUpdateRequestSchema = z.object({ presetId: id, preset: z.record(z.string(), z.unknown()) }).strict()
export const billingPresetDeleteRequestSchema = z.object({ presetId: id }).strict()
export const billingPresetImportRequestSchema = z.object({ kind: z.literal('billing-presets'), format: z.enum(['json', 'csv']) }).strict()
export const effectiveBillingQueryRequestSchema = z.object({ pileId }).strict()
export const platformQueryRequestSchema = z.object({ pileId }).strict()
export const orderQueryRequestSchema = z.object({ orderId: id }).strict()
export const manualResendRequestSchema = z.object({ orderId: id }).strict()
export const logQueryRequestSchema = z.object({ pageSize, cursor: z.string().min(1).max(256).optional(), pileId: pileId.optional(), gunId: gunId.optional(), direction: z.enum(['in', 'out']).optional(), keyword: z.string().max(128).optional() }).strict()
export const retentionUpdateRequestSchema = z.object({ days: z.number().int().min(1).max(365) }).strict()
export const retentionStatusRequestSchema = empty()
export const testClockOffsetGetRequestSchema = empty()
export const testClockOffsetUpdateRequestSchema = z.object({ offsetMs: z.number().int().min(-31536000000).max(31536000000) }).strict()
export const testBundleExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('test-bundle') })
export const approvedBundleExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('approved-bundle') })
export const logExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('logs') })
export const configExportRequestSchema = z.object({ kind: z.literal('configuration'), redactSensitive: z.boolean() }).strict()

export const OPERATION_SCHEMAS = {
  bootstrap: bootstrapRequestSchema, getSnapshot: getSnapshotRequestSchema, subscribe: subscribeRequestSchema, unsubscribe: unsubscribeRequestSchema,
  pileList: pileListRequestSchema, pileGet: pileGetRequestSchema, pileCreate: pileCreateRequestSchema, pileCopy: pileCopyRequestSchema, pileUpdate: pileUpdateRequestSchema, pileDelete: pileDeleteRequestSchema,
  configurationImportJson: configurationImportJsonRequestSchema, configurationImportCsv: configurationImportCsvRequestSchema, configurationExport: configurationExportRequestSchema, batchStart: batchStartRequestSchema, batchStop: batchStopRequestSchema, pileDisconnect: pileDisconnectRequestSchema, pileRecover: pileRecoverRequestSchema, pileRestart: pileRestartRequestSchema,
  take: takeRequestSchema, return: returnRequestSchema, plug: plugRequestSchema, unplug: unplugRequestSchema, startByCard: startByCardRequestSchema, startByVin: startByVinRequestSchema, localStop: localStopRequestSchema, emergencyStop: emergencyStopRequestSchema, reset: resetRequestSchema, deviceFault: deviceFaultRequestSchema, clearFault: clearFaultRequestSchema, bmsReady: bmsReadyRequestSchema, bmsAbnormal: bmsAbnormalRequestSchema,
  scenarioList: scenarioListRequestSchema, scenarioSave: scenarioSaveRequestSchema, scenarioLoad: scenarioLoadRequestSchema, scenarioDelete: scenarioDeleteRequestSchema, scenarioApply: scenarioApplyRequestSchema, pauseScenario: pauseScenarioRequestSchema, resumeScenario: resumeScenarioRequestSchema, nextStage: nextStageRequestSchema, injectFault: injectFaultRequestSchema,
  billingPresetList: billingPresetListRequestSchema, billingPresetCreate: billingPresetCreateRequestSchema, billingPresetUpdate: billingPresetUpdateRequestSchema, billingPresetDelete: billingPresetDeleteRequestSchema, billingPresetImport: billingPresetImportRequestSchema, effectiveBillingQuery: effectiveBillingQueryRequestSchema, platformQuery: platformQueryRequestSchema, orderQuery: orderQueryRequestSchema, manualResend: manualResendRequestSchema,
  logQuery: logQueryRequestSchema, retentionUpdate: retentionUpdateRequestSchema, retentionStatus: retentionStatusRequestSchema, testClockOffsetGet: testClockOffsetGetRequestSchema, testClockOffsetUpdate: testClockOffsetUpdateRequestSchema, testBundleExport: testBundleExportRequestSchema, approvedBundleExport: approvedBundleExportRequestSchema, logExport: logExportRequestSchema, configExport: configExportRequestSchema,
} as const

export type Operation = keyof typeof OPERATION_SCHEMAS
export type RequestOf<O extends Operation> = z.infer<(typeof OPERATION_SCHEMAS)[O]>
export type JsonSafe = string | number | boolean | null | JsonSafe[] | { [key: string]: JsonSafe }
export type OperationResult<T> = { contractVersion: typeof CONTRACT_VERSION; operation: string; ok: true; value: T } | { contractVersion: typeof CONTRACT_VERSION; operation: string; ok: false; error: { code: string; message: string; details?: JsonSafe } }

export function successResult<T>(operation: string, value: T): OperationResult<T> {
  return { contractVersion: CONTRACT_VERSION, operation, ok: true, value: serializeDto(value) as T }
}

export function errorResult(operation: string, code: string, message: string, details?: unknown): OperationResult<never> {
  return { contractVersion: CONTRACT_VERSION, operation, ok: false, error: { code, message, ...(details === undefined ? {} : { details: serializeDto(details) as JsonSafe }) } }
}

export function parseRequest<O extends Operation>(operation: O, input: unknown): OperationResult<RequestOf<O>> {
  const schema = OPERATION_SCHEMAS[operation]
  if (!schema) return errorResult(String(operation), 'INVALID_OPERATION', 'Unknown IPC operation') as OperationResult<RequestOf<O>>
  const parsed = schema.safeParse(input)
  return parsed.success ? successResult<RequestOf<O>>(operation, parsed.data as RequestOf<O>) : errorResult(operation, 'INVALID_REQUEST', parsed.error.message) as OperationResult<RequestOf<O>>
}

export function serializeDto(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString(10)
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return value.toString('hex')
  if (Array.isArray(value)) return value.map(serializeDto)
  if (value && typeof value === 'object') {
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError('DTO must be a plain object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serializeDto(v)]))
  }
  if (value === undefined) throw new TypeError('DTO contains undefined')
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('DTO contains non-finite number')
  if (typeof value === 'string') {
    if (/^(?:[A-Za-z]:|[\\/])|[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) throw new TypeError('DTO contains path-like string')
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  throw new TypeError('DTO contains non-serializable value')
}
