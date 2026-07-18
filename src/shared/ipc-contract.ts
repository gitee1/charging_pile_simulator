import { z } from 'zod'

export const CONTRACT_VERSION = 'v1' as const
const id = z.string().min(1).max(128).refine((v) => !/[\\/]/.test(v), 'path-like value is not allowed')
const pageSize = z.number().int().min(1).max(500).default(100)
const empty = () => z.object({}).strict()
const list = z.object({ pageSize, cursor: z.string().min(1).max(256).optional() }).strict()

export const bootstrapRequestSchema = empty()
export const getSnapshotRequestSchema = empty()
export const subscribeRequestSchema = empty()
export const unsubscribeRequestSchema = z.object({ subscriptionId: id }).strict()
export const pileListRequestSchema = list
export const pileGetRequestSchema = z.object({ pileId: id }).strict()
export const pileCreateRequestSchema = z.object({ config: z.record(z.string(), z.unknown()) }).strict()
export const pileCopyRequestSchema = z.object({ pileId: id, name: z.string().min(1).max(128) }).strict()
export const pileUpdateRequestSchema = z.object({ pileId: id, config: z.record(z.string(), z.unknown()) }).strict()
export const pileDeleteRequestSchema = z.object({ pileId: id }).strict()
export const configurationImportJsonRequestSchema = z.object({ kind: z.literal('configuration') }).strict()
export const configurationImportCsvRequestSchema = z.object({ kind: z.literal('configuration') }).strict()
export const exportRequestSchema = z.object({ kind: z.enum(['configuration', 'logs', 'test-bundle']), redactSensitive: z.boolean() }).strict()
export const configurationExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('configuration') })
export const batchStartRequestSchema = z.object({ pileIds: z.array(id).min(1).max(10) }).strict()
export const batchStopRequestSchema = z.object({ pileIds: z.array(id).min(1).max(10) }).strict()
export const pileDisconnectRequestSchema = z.object({ pileId: id }).strict()
export const pileRecoverRequestSchema = z.object({ pileId: id }).strict()
export const pileRestartRequestSchema = z.object({ pileId: id }).strict()
export const takeRequestSchema = z.object({ pileId: id, gunId: id }).strict()
export const returnRequestSchema = takeRequestSchema
export const plugRequestSchema = takeRequestSchema
export const unplugRequestSchema = takeRequestSchema
export const startByCardRequestSchema = takeRequestSchema.extend({ card: z.string().min(1).max(64) })
export const startByVinRequestSchema = takeRequestSchema.extend({ vin: z.string().min(1).max(64) })
export const localStopRequestSchema = takeRequestSchema
export const emergencyStopRequestSchema = takeRequestSchema
export const resetRequestSchema = takeRequestSchema
export const deviceFaultRequestSchema = takeRequestSchema.extend({ fault: z.enum(['module', 'temperature', 'lock', 'bms-timeout']) })
export const clearFaultRequestSchema = takeRequestSchema
export const bmsReadyRequestSchema = takeRequestSchema
export const bmsAbnormalRequestSchema = takeRequestSchema.extend({ reason: z.enum(['bms-timeout', 'charging-abort']) })
export const scenarioListRequestSchema = z.object({ pileId: id.optional(), pageSize, cursor: z.string().min(1).max(256).optional() }).strict()
export const scenarioSaveRequestSchema = z.object({ scenarioId: id.optional(), scenario: z.record(z.string(), z.unknown()) }).strict()
export const scenarioLoadRequestSchema = z.object({ scenarioId: id }).strict()
export const scenarioDeleteRequestSchema = z.object({ scenarioId: id }).strict()
export const scenarioApplyRequestSchema = z.object({ pileId: id, scenarioId: id }).strict()
export const pauseScenarioRequestSchema = z.object({ pileId: id }).strict()
export const resumeScenarioRequestSchema = z.object({ pileId: id }).strict()
export const nextStageRequestSchema = z.object({ pileId: id, gunId: id }).strict()
export const injectFaultRequestSchema = z.object({ pileId: id, gunId: id, fault: z.string().min(1).max(64), parameters: z.record(z.string(), z.unknown()).optional() }).strict()
export const billingPresetListRequestSchema = list
export const billingPresetCreateRequestSchema = z.object({ preset: z.record(z.string(), z.unknown()) }).strict()
export const billingPresetUpdateRequestSchema = z.object({ presetId: id, preset: z.record(z.string(), z.unknown()) }).strict()
export const billingPresetDeleteRequestSchema = z.object({ presetId: id }).strict()
export const billingPresetImportRequestSchema = z.object({ kind: z.literal('billing-presets') }).strict()
export const effectiveBillingQueryRequestSchema = z.object({ pileId: id }).strict()
export const platformQueryRequestSchema = z.object({ pileId: id }).strict()
export const orderQueryRequestSchema = z.object({ orderId: id }).strict()
export const manualResendRequestSchema = z.object({ orderId: id }).strict()
export const logQueryRequestSchema = z.object({ pageSize, cursor: z.string().min(1).max(256).optional(), pileId: id.optional(), gunId: id.optional(), direction: z.enum(['in', 'out']).optional(), keyword: z.string().max(128).optional() }).strict()
export const retentionUpdateRequestSchema = z.object({ days: z.number().int().min(1).max(365) }).strict()
export const retentionStatusRequestSchema = empty()
export const testClockOffsetGetRequestSchema = empty()
export const testClockOffsetUpdateRequestSchema = z.object({ offsetMs: z.number().int().min(-31536000000).max(31536000000) }).strict()
export const testBundleExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('test-bundle') })
export const logExportRequestSchema = exportRequestSchema.extend({ kind: z.literal('logs') })
export const configExportRequestSchema = configurationExportRequestSchema

export const OPERATION_SCHEMAS = {
  bootstrap: bootstrapRequestSchema, getSnapshot: getSnapshotRequestSchema, subscribe: subscribeRequestSchema, unsubscribe: unsubscribeRequestSchema,
  pileList: pileListRequestSchema, pileGet: pileGetRequestSchema, pileCreate: pileCreateRequestSchema, pileCopy: pileCopyRequestSchema, pileUpdate: pileUpdateRequestSchema, pileDelete: pileDeleteRequestSchema,
  configurationImportJson: configurationImportJsonRequestSchema, configurationImportCsv: configurationImportCsvRequestSchema, configurationExport: configurationExportRequestSchema, batchStart: batchStartRequestSchema, batchStop: batchStopRequestSchema, pileDisconnect: pileDisconnectRequestSchema, pileRecover: pileRecoverRequestSchema, pileRestart: pileRestartRequestSchema,
  take: takeRequestSchema, return: returnRequestSchema, plug: plugRequestSchema, unplug: unplugRequestSchema, startByCard: startByCardRequestSchema, startByVin: startByVinRequestSchema, localStop: localStopRequestSchema, emergencyStop: emergencyStopRequestSchema, reset: resetRequestSchema, deviceFault: deviceFaultRequestSchema, clearFault: clearFaultRequestSchema, bmsReady: bmsReadyRequestSchema, bmsAbnormal: bmsAbnormalRequestSchema,
  scenarioList: scenarioListRequestSchema, scenarioSave: scenarioSaveRequestSchema, scenarioLoad: scenarioLoadRequestSchema, scenarioDelete: scenarioDeleteRequestSchema, scenarioApply: scenarioApplyRequestSchema, pauseScenario: pauseScenarioRequestSchema, resumeScenario: resumeScenarioRequestSchema, nextStage: nextStageRequestSchema, injectFault: injectFaultRequestSchema,
  billingPresetList: billingPresetListRequestSchema, billingPresetCreate: billingPresetCreateRequestSchema, billingPresetUpdate: billingPresetUpdateRequestSchema, billingPresetDelete: billingPresetDeleteRequestSchema, billingPresetImport: billingPresetImportRequestSchema, effectiveBillingQuery: effectiveBillingQueryRequestSchema, platformQuery: platformQueryRequestSchema, orderQuery: orderQueryRequestSchema, manualResend: manualResendRequestSchema,
  logQuery: logQueryRequestSchema, retentionUpdate: retentionUpdateRequestSchema, retentionStatus: retentionStatusRequestSchema, testClockOffsetGet: testClockOffsetGetRequestSchema, testClockOffsetUpdate: testClockOffsetUpdateRequestSchema, testBundleExport: testBundleExportRequestSchema, logExport: logExportRequestSchema, configExport: configExportRequestSchema,
} as const

export type Operation = keyof typeof OPERATION_SCHEMAS
export type RequestOf<O extends Operation> = z.infer<(typeof OPERATION_SCHEMAS)[O]>
export type OperationResult<T> = { contractVersion: typeof CONTRACT_VERSION; operation: string; ok: true; value: T } | { contractVersion: typeof CONTRACT_VERSION; operation: string; ok: false; error: { code: string; message: string; details?: unknown } }

export function parseRequest<O extends Operation>(operation: O, input: unknown): OperationResult<RequestOf<O>> {
  const schema = OPERATION_SCHEMAS[operation]
  if (!schema) return { contractVersion: CONTRACT_VERSION, operation: String(operation), ok: false, error: { code: 'INVALID_OPERATION', message: 'Unknown IPC operation' } } as OperationResult<RequestOf<O>>
  const parsed = schema.safeParse(input)
  return parsed.success ? { contractVersion: CONTRACT_VERSION, operation, ok: true, value: parsed.data as RequestOf<O> } : { contractVersion: CONTRACT_VERSION, operation, ok: false, error: { code: 'INVALID_REQUEST', message: parsed.error.message } }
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
  if (value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  throw new TypeError('DTO contains non-serializable value')
}
