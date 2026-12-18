import { reactive } from 'vue'

import type { PreloadApi } from '../../../preload/api'
import type { PlatformQrCodeType } from '../../../shared/qr-code'
import type { Operation, OperationResult, RequestOf } from '../../../shared/ipc-contract'

export const RATE_FIELD_KEYS = [
  'sharpElectricityRate', 'sharpServiceRate', 'peakElectricityRate', 'peakServiceRate',
  'flatElectricityRate', 'flatServiceRate', 'valleyElectricityRate', 'valleyServiceRate',
] as const

export interface BillingModelDraft {
  modelCode: string
  sharpElectricityRate: string; sharpServiceRate: string; peakElectricityRate: string; peakServiceRate: string
  flatElectricityRate: string; flatServiceRate: string; valleyElectricityRate: string; valleyServiceRate: string
  lossPercent: number; periods: number[]
}
export interface BillingPresetDraft { id: string; name: string; model: BillingModelDraft }
export interface TwoWheelParametersDetail {
  mode: number; volume: number; localCoinMinutes: number; localCardMinutes: number
  cardFee: number; cardRefund: number; gearPower: readonly number[]; stageRatio: readonly number[]
  fullStop: number; floatPower: number; floatSeconds: number; deductionSeconds: number; temperatureProtection: number
}
export interface InspectorDetails {
  protocolFamily?: 'V16' | 'TWO_WHEEL'
  pileCode: string; gunCode?: string; localModelCode?: string; effectiveModelCode?: string
  billingModel?: BillingModelDraft
  twoWheelParameters?: TwoWheelParametersDetail
  activeOrder?: { orderId: string; modelCode?: string; clockOffsetMs?: number; ratedPowerKw?: string }
  workAllowed?: boolean; ratedPowerPercent?: number; effectivePowerCapKw?: string; effectiveClock?: string
  lastTimeSync?: { platformTime: string; receivedAt: string; offsetMs: number }
  qrCode?: { qrType: PlatformQrCodeType; receivedAt: string }
  balances: readonly { card: string; balanceCents: string; balanceYuan: string }[]
  history: readonly { at: string; summary: string }[]
}
export type OrderStatus = 'active' | 'pending' | 'confirmed' | 'illegal' | 'exhausted' | 'zero-energy'
export interface OrderDetails { orderId: string; status: OrderStatus; modelCode: string; clockOffsetMs: number; retryCount: number }
export interface ToolSettings { testClockOffsetMs: number; retentionDays: number; rolledFileCount: number; nextCleanupAt: number }

type DetailsApi = Partial<{ [O in Operation]: (request: RequestOf<O>) => Promise<OperationResult<unknown>> }>
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown, fallback = '') => value === undefined || value === null ? fallback : String(value)
const finite = (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : Array.isArray(record(value).items) ? record(value).items as unknown[] : []
const validResult = (operation: string, value: unknown): value is OperationResult<unknown> => {
  const result = record(value); return result.contractVersion === 'v1' && result.operation === operation && typeof result.ok === 'boolean'
}
const yuan = (cents: unknown) => {
  const raw = text(cents, '0'); if (!/^-?\d+$/.test(raw)) return '0.00'
  const negative = raw.startsWith('-'); const digits = negative ? raw.slice(1) : raw
  return `${negative ? '-' : ''}${digits.slice(0, -2) || '0'}.${digits.padStart(2, '0').slice(-2)}`
}
const readableTime = (value: unknown): string => {
  if (value === undefined || value === null || value === '') return ''
  const timestamp = typeof value === 'number' || /^\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value))
  if (!Number.isFinite(timestamp)) return text(value)
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return text(value)
  const pad = (part: number, length = 2) => String(part).padStart(length, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function createEmptyBillingPreset(): BillingPresetDraft {
  return { id: 'billing-1', name: '新建计费模型', model: { modelCode: '0001', sharpElectricityRate: '0', sharpServiceRate: '0', peakElectricityRate: '0', peakServiceRate: '0', flatElectricityRate: '0', flatServiceRate: '0', valleyElectricityRate: '0', valleyServiceRate: '0', lossPercent: 0, periods: Array(48).fill(2) } }
}

function normalizePreset(value: unknown): BillingPresetDraft {
  const source = record(value); const model = record(source.model)
  return { id: text(source.id), name: text(source.name), model: { modelCode: text(model.modelCode), sharpElectricityRate: text(model.sharpElectricityRate), sharpServiceRate: text(model.sharpServiceRate), peakElectricityRate: text(model.peakElectricityRate), peakServiceRate: text(model.peakServiceRate), flatElectricityRate: text(model.flatElectricityRate), flatServiceRate: text(model.flatServiceRate), valleyElectricityRate: text(model.valleyElectricityRate), valleyServiceRate: text(model.valleyServiceRate), lossPercent: finite(model.lossPercent), periods: Array.isArray(model.periods) && model.periods.length === 48 ? model.periods.map((period) => finite(period)) : Array(48).fill(2) } }
}

function normalizeBillingModel(value: unknown): BillingModelDraft | undefined {
  const model = record(value)
  if (!Object.keys(model).length) return undefined
  return { modelCode: text(model.modelCode), sharpElectricityRate: text(model.sharpElectricityRate), sharpServiceRate: text(model.sharpServiceRate), peakElectricityRate: text(model.peakElectricityRate), peakServiceRate: text(model.peakServiceRate), flatElectricityRate: text(model.flatElectricityRate), flatServiceRate: text(model.flatServiceRate), valleyElectricityRate: text(model.valleyElectricityRate), valleyServiceRate: text(model.valleyServiceRate), lossPercent: finite(model.lossPercent), periods: Array.isArray(model.periods) && model.periods.length === 48 ? model.periods.map((period) => finite(period)) : Array(48).fill(2) }
}

function normalizeTwoWheelParameters(value: unknown): TwoWheelParametersDetail | undefined {
  const source = record(value)
  const gearPower = source.gearPower
  const stageRatio = source.stageRatio
  if (!Array.isArray(gearPower) || gearPower.length < 5 || !Array.isArray(stageRatio) || stageRatio.length < 5) return undefined
  const values = ['mode', 'volume', 'localCoinMinutes', 'localCardMinutes', 'cardFee', 'cardRefund', 'fullStop', 'floatPower', 'floatSeconds', 'deductionSeconds', 'temperatureProtection']
  if (values.some((key) => !Number.isFinite(Number(source[key])))) return undefined
  return {
    mode: finite(source.mode), volume: finite(source.volume), localCoinMinutes: finite(source.localCoinMinutes), localCardMinutes: finite(source.localCardMinutes),
    cardFee: finite(source.cardFee), cardRefund: finite(source.cardRefund), gearPower: gearPower.slice(0, 5).map((power) => finite(power)),
    stageRatio: stageRatio.slice(0, 5).map((ratio) => finite(ratio)), fullStop: finite(source.fullStop), floatPower: finite(source.floatPower),
    floatSeconds: finite(source.floatSeconds), deductionSeconds: finite(source.deductionSeconds), temperatureProtection: finite(source.temperatureProtection),
  }
}

const PLATFORM_HISTORY_LABELS: Readonly<Partial<Record<number, string>>> = {
  0x0a: '计费模型', 0x42: '卡余额更新', 0x52: '工作参数设置', 0x56: '平台对时', 0x58: '计费模型设置', 0xf0: '二维码下发',
}

function normalizeInspector(value: unknown): InspectorDetails {
  const source = record(value); const order = record(source.activeOrder)
  const protocolFamily = source.protocolFamily === 'TWO_WHEEL' ? 'TWO_WHEEL' : source.protocolFamily === 'V16' ? 'V16' : undefined
  // The automotive billing query has a fallback model even for an unstarted two-wheel pile.
  // Prefer the selected pile's configured C3 values until the running runtime reports its live ones.
  const twoWheelParameters = protocolFamily === 'TWO_WHEEL'
    ? normalizeTwoWheelParameters(source.twoWheelParameters ?? source)
    : undefined
  const billingModel = protocolFamily === 'TWO_WHEEL' ? undefined : normalizeBillingModel(source.billingModel ?? source.effectiveBillingModel)
  const balances = Array.isArray(source.balances) ? source.balances.map((entry) => { const item = record(entry); const cents = text(item.balanceCents ?? item.balance); return { card: text(item.card ?? item.physicalCardHex), balanceCents: cents, balanceYuan: yuan(cents) } }) : []
  const history = (Array.isArray(source.history) ? source.history : []).slice(-20).reverse().map((entry) => {
    const item = record(entry)
    const label = PLATFORM_HISTORY_LABELS[Number(item.frameType)]
    return {
      at: readableTime(item.at ?? item.receivedAt),
      summary: text(item.summary ?? item.kind) || (label ? `${label} · ${item.result === 'applied' ? '已生效' : '未生效'}` : '平台设置'),
    }
  })
  const sync = record(source.lastTimeSync)
  const lastTimeSync = typeof sync.offsetMs === 'number' && Number.isSafeInteger(sync.offsetMs) &&
    typeof sync.platformTimeMs === 'number' && Number.isFinite(sync.platformTimeMs) &&
    typeof sync.receivedAt === 'number' && Number.isFinite(sync.receivedAt)
    ? { platformTime: readableTime(sync.platformTimeMs), receivedAt: readableTime(sync.receivedAt), offsetMs: sync.offsetMs }
    : undefined
  const receivedQr = record(source.qrCode)
  const qrCode: InspectorDetails['qrCode'] = (receivedQr.qrType === 0 || receivedQr.qrType === 1) &&
    typeof receivedQr.receivedAt === 'number' && Number.isFinite(receivedQr.receivedAt)
    ? { qrType: receivedQr.qrType, receivedAt: readableTime(receivedQr.receivedAt) }
    : undefined
  const powerPercent = source.powerPercent ?? source.ratedPowerPercent
  const effectiveModelCode = text(source.effectiveModelCode ?? source.modelCode)
  return {
    pileCode: text(source.pileCode),
    ...(protocolFamily ? { protocolFamily } : {}),
    ...(text(source.gunCode) ? { gunCode: text(source.gunCode) } : {}),
    ...(protocolFamily === 'TWO_WHEEL' ? {} : {
      ...(text(source.localModelCode) ? { localModelCode: text(source.localModelCode) } : {}),
      ...(effectiveModelCode ? { effectiveModelCode } : {}),
      ...(lastTimeSync ? { lastTimeSync } : {}),
      ...(qrCode ? { qrCode } : {}),
    }),
    ...(billingModel ? { billingModel } : {}),
    ...(twoWheelParameters ? { twoWheelParameters } : {}),
    ...(Object.keys(order).length ? { activeOrder: {
      orderId: text(order.orderId),
      ...(text(order.modelCode) ? { modelCode: text(order.modelCode) } : {}),
      ...(Number.isFinite(Number(order.clockOffsetMs)) ? { clockOffsetMs: Number(order.clockOffsetMs) } : {}),
      ...(text(order.ratedPowerKw) ? { ratedPowerKw: text(order.ratedPowerKw) } : {}),
    } } : {}),
    ...(typeof source.workAllowed === 'boolean' ? { workAllowed: source.workAllowed } : {}),
    ...(Number.isFinite(Number(powerPercent)) ? { ratedPowerPercent: Number(powerPercent) } : {}),
    ...(text(source.effectivePowerCapKw) ? { effectivePowerCapKw: text(source.effectivePowerCapKw) } : {}),
    ...(text(source.effectiveClock) ? { effectiveClock: readableTime(source.effectiveClock) } : {}),
    balances,
    history,
  }
}

function normalizeOrder(value: unknown): OrderDetails {
  const source = record(value); const allowed: readonly OrderStatus[] = ['active', 'pending', 'confirmed', 'illegal', 'exhausted', 'zero-energy']
  const status = allowed.includes(source.status as OrderStatus) ? source.status as OrderStatus : 'pending'
  return { orderId: text(source.orderId), status, modelCode: text(source.modelCode), clockOffsetMs: finite(source.clockOffsetMs), retryCount: finite(source.retryCount) }
}

declare global { interface Window { ykc: PreloadApi } }
const rendererApi = (): DetailsApi => typeof window !== 'undefined' && window.ykc ? window.ykc : {}

export function createDetailsStore(api: DetailsApi = rendererApi()) {
  const state = reactive({ presets: [] as BillingPresetDraft[], inspector: null as InspectorDetails | null, orders: [] as OrderDetails[], toolSettings: { testClockOffsetMs: 0, retentionDays: 30, rolledFileCount: 0, nextCleanupAt: 0 } as ToolSettings, busy: false, error: '', notice: '' })
  let inspectorLoadGeneration = 0
  const call = async <O extends Operation>(operation: O, request: RequestOf<O>): Promise<unknown | null> => {
    state.busy = true; state.error = ''; state.notice = ''
    try {
      const method = api[operation] as ((input: RequestOf<O>) => Promise<unknown>) | undefined
      if (!method) throw new Error('当前环境不支持该操作')
      const result = await method(request)
      if (!validResult(operation, result)) throw new Error('服务返回格式不正确')
      if (!result.ok) { state.error = result.error.message || '操作失败'; return null }
      return result.value
    } catch (error) { state.error = error instanceof Error ? error.message : '操作失败'; return null } finally { state.busy = false }
  }
  const refreshPresets = async () => { const value = await call('billingPresetList', { pageSize: 100 }); if (value !== null) state.presets = list(value).map(normalizePreset); return value !== null }
  return {
    get presets() { return state.presets as readonly BillingPresetDraft[] }, get inspector() { return state.inspector }, get orders() { return state.orders as readonly OrderDetails[] }, get toolSettings() { return state.toolSettings as Readonly<ToolSettings> }, get busy() { return state.busy }, get error() { return state.error }, get notice() { return state.notice },
    setPresets(values: readonly unknown[]) { state.presets = values.map(normalizePreset) }, setInspector(value: unknown) { state.inspector = normalizeInspector(value) }, setOrders(values: readonly unknown[]) { state.orders = values.map(normalizeOrder) }, refreshPresets,
    async createPreset(preset: BillingPresetDraft) { const payload = normalizePreset(preset); const value = await call('billingPresetCreate', { preset: payload as unknown as Record<string, unknown> }); if (value !== null) state.presets = [...state.presets.filter(({ id }) => id !== preset.id), normalizePreset(value)]; return value !== null },
    async updatePreset(presetId: string, preset: BillingPresetDraft) { const payload = normalizePreset(preset); const value = await call('billingPresetUpdate', { presetId, preset: payload as unknown as Record<string, unknown> }); if (value !== null) state.presets = state.presets.map((item) => item.id === presetId ? normalizePreset(value) : item); return value !== null },
    async deletePreset(presetId: string) { const value = await call('billingPresetDelete', { presetId }); if (value !== null) state.presets = state.presets.filter(({ id }) => id !== presetId); return value !== null },
    async importPresets(format: 'json' | 'csv') { const value = await call('billingPresetImport', { kind: 'billing-presets', format }); if (value !== null) state.presets = list(value).map(normalizePreset); return value !== null },
    async loadInspector(pileId: string, pileConfig?: unknown) { const generation = ++inspectorLoadGeneration; const [billing, platform] = await Promise.all([call('effectiveBillingQuery', { pileId }), call('platformQuery', { pileId })]); if (generation === inspectorLoadGeneration) state.inspector = normalizeInspector({ pileCode: pileId, ...record(pileConfig), ...record(billing), ...record(platform), protocolFamily: text(record(platform).protocolFamily, text(record(billing).protocolFamily, text(record(pileConfig).protocolFamily))) }); return billing !== null && platform !== null },
    async loadOrders() { const value = await call('orderList', { pageSize: 100 }); if (value !== null) state.orders = list(value).map(normalizeOrder); return value !== null },
    async loadOrder(orderId: string) { const value = await call('orderQuery', { orderId }); if (value !== null) { const order = normalizeOrder(value); state.orders = [order, ...state.orders.filter((item) => item.orderId !== order.orderId)] } return value !== null },
    canResend(order: OrderDetails) { return order.status !== 'active' && order.status !== 'confirmed' },
    async resend(orderId: string) { const value = await call('manualResend', { orderId }); if (value !== null) state.notice = '补传命令已接受'; return value !== null },
    async loadToolSettings() { const [clock, retention] = await Promise.all([call('testClockOffsetGet', {}), call('retentionStatus', {})]); state.toolSettings = { testClockOffsetMs: finite(record(clock).offsetMs), retentionDays: finite(record(retention).days, 30), rolledFileCount: finite(record(retention).rolledFileCount), nextCleanupAt: finite(record(retention).nextCleanupAt) }; return clock !== null && retention !== null },
    async updateClockOffset(offsetMs: number) { const value = await call('testClockOffsetUpdate', { offsetMs }); if (value !== null) state.toolSettings.testClockOffsetMs = finite(record(value).offsetMs, offsetMs); return value !== null },
    async updateRetention(days: number) { const value = await call('retentionUpdate', { days }); if (value !== null) state.toolSettings = { ...state.toolSettings, retentionDays: finite(record(value).days, days), rolledFileCount: finite(record(value).rolledFileCount, state.toolSettings.rolledFileCount), nextCleanupAt: finite(record(value).nextCleanupAt, state.toolSettings.nextCleanupAt) }; return value !== null },
  }
}

export type DetailsStore = ReturnType<typeof createDetailsStore>
export { readableTime }
let singleton: DetailsStore | undefined
export function getDetailsStore(): DetailsStore { singleton ??= createDetailsStore(); return singleton }
export function resetDetailsStoreForTests(): void { singleton = undefined }
