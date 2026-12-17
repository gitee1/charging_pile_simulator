import { reactive } from 'vue'

import type { PreloadApi } from '../../../preload/api'
import type { OperationResult, RequestOf } from '../../../shared/ipc-contract'
import type { ProtocolFamily } from '../../../core/domain/pile-fields'

export interface LogFilters { pileId?: string; gunId?: string; type?: number; direction?: 'in' | 'out'; error?: boolean; from?: number; to?: number; keyword?: string }
export interface LogEntry { timestamp: number; displayTime: string; pileId: string; gunId: string; direction: string; protocolFamily?: ProtocolFamily; protocolVersion?: number; sequence?: number; type?: number; parseResult: string; crc: string; hex: string; summary: string; error: boolean }
type LogsApi = Partial<Pick<PreloadApi, 'logQuery' | 'logExport' | 'subscribe' | 'unsubscribe'>>
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown, fallback = '') => value === undefined || value === null ? fallback : String(value)
const validResult = (operation: string, value: unknown): value is OperationResult<unknown> => { const result = record(value); return result.contractVersion === 'v1' && result.operation === operation && typeof result.ok === 'boolean' }
const sanitizeSummary = (value: unknown) => text(value)
  .replace(/\b(card|physicalCard|logicalCard|vin)=\S+/gi, '$1=<masked>')
  .replace(/\b[0-9A-Fa-f]{16}\b/g, (card) => `${'*'.repeat(12)}${card.slice(-4)}`)
  .replace(/\b[A-HJ-NPR-Z0-9]{17}\b/gi, (vin) => `${'*'.repeat(13)}${vin.slice(-4)}`)
const faultInjectionSummary = (result: unknown): string => {
  if (result === 'APPLIED') return '故障注入已应用'
  if (result === 'QUEUED') return '故障注入已排队'
  if (result === 'REJECTED') return '故障注入被拒绝'
  return '故障注入'
}
const displayTime = (value: unknown): string => {
  const timestamp = Number(value)
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '--'
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return '--'
  const pad = (part: number, length = 2) => String(part).padStart(length, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
function normalizeEntry(value: unknown): LogEntry {
  const source = record(value); const type = Number(source.type); const sequence = Number(source.sequence); const protocolVersion = Number(source.protocolVersion)
  const timestamp = Number(source.timestamp ?? source.at ?? 0)
  const parseResult = text(source.parseResult ?? source.detail, 'OK'); const direction = text(source.direction).toUpperCase()
  const protocolFamily = source.protocolFamily === 'V16' || source.protocolFamily === 'TWO_WHEEL' ? source.protocolFamily : undefined
  const fallbackSummary = source.kind === 'fault-injected' ? faultInjectionSummary(source.result) : source.kind ?? parseResult
  return { timestamp, displayTime: displayTime(timestamp), pileId: text(source.pileId), gunId: text(source.gunId), direction, ...(protocolFamily ? { protocolFamily } : {}), ...(Number.isInteger(protocolVersion) ? { protocolVersion } : {}), ...(Number.isInteger(sequence) ? { sequence } : {}), ...(Number.isInteger(type) ? { type } : {}), parseResult, crc: text(source.crc, 'NOT_CHECKED').toUpperCase(), hex: text(source.hex ?? source.rawHex), summary: sanitizeSummary(source.summary ?? source.message ?? fallbackSummary), error: source.error === true || /ERROR|INVALID/i.test(`${parseResult}:${source.crc}`) }
}
declare global { interface Window { ykc: PreloadApi } }
const rendererApi = (): LogsApi => typeof window !== 'undefined' && window.ykc ? window.ykc : {}

export function createLogsStore(api: LogsApi = rendererApi(), limit = 500) {
  const state = reactive({ filters: {} as LogFilters, entries: [] as LogEntry[], dockEntry: undefined as LogEntry | undefined, nextCursor: '', malformedCount: 0, rolledFileCount: 0, paused: false, backlogCount: 0, busy: false, error: '', notice: '' })
  let latestWhilePaused: unknown
  let liveSubscriptionId = ''
  let liveFlight: Promise<boolean> | undefined
  const query = async (cursor?: string, filters = state.filters) => {
    state.busy = true; state.error = ''
    try {
      if (!api.logQuery) throw new Error('当前环境不支持日志查询')
      const request = { pageSize: 100, ...filters, ...(cursor ? { cursor } : {}) } as RequestOf<'logQuery'>
      const result = await api.logQuery(request)
      if (!validResult('logQuery', result)) throw new Error('服务返回格式不正确')
      if (!result.ok) { state.error = result.error.message; return null }
      return record(result.value)
    } catch (error) { state.error = error instanceof Error ? error.message : '日志查询失败'; return null } finally { state.busy = false }
  }
  const isFiltered = () => Object.keys(state.filters).length > 0
  const normalizeFilters = (filters: LogFilters): LogFilters =>
    Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined && value !== ''))
  const refresh = async (filters = state.filters) => {
    if (state.busy) return false
    const nextFilters = normalizeFilters(filters)
    const value = await query(undefined, nextFilters)
    if (!value) return false
    state.filters = nextFilters
    const items = Array.isArray(value.items) ? value.items.map(normalizeEntry) : []
    state.entries = items.slice(0, limit)
    if (!isFiltered()) state.dockEntry = state.entries[0]
    state.nextCursor = text(value.nextCursor)
    state.malformedCount = Array.isArray(value.malformed) ? value.malformed.length : 0
    state.rolledFileCount = Number(value.rolledFileCount ?? 0)
    return true
  }
  const startLive = async () => {
    if (liveSubscriptionId) return true
    if (liveFlight) return liveFlight
    if (!api.subscribe) return false
    liveFlight = (async () => {
      try {
        const result = await api.subscribe?.({}, (event) => {
          if (event && typeof event === 'object' && 'log' in event) store.pushLive((event as { log: unknown }).log)
        })
        if (!validResult('subscribe', result)) return false
        if (!result.ok) return false
        liveSubscriptionId = text(record(result.value).subscriptionId)
        return liveSubscriptionId !== ''
      } finally { liveFlight = undefined }
    })()
    return liveFlight
  }
  const stopLive = async () => {
    const id = liveSubscriptionId
    liveSubscriptionId = ''
    if (!id || !api.unsubscribe) return false
    await api.unsubscribe({ subscriptionId: id })
    return true
  }
  const store = {
    get filters() { return { ...state.filters } }, get entries() { return state.entries as readonly LogEntry[] }, get dockEntry() { return state.dockEntry }, get nextCursor() { return state.nextCursor }, get malformedCount() { return state.malformedCount }, get rolledFileCount() { return state.rolledFileCount }, get paused() { return state.paused }, get backlogCount() { return state.backlogCount }, get busy() { return state.busy }, get error() { return state.error }, get notice() { return state.notice },
    setFilters(filters: LogFilters) { state.filters = normalizeFilters(filters) },
    replaceEntries(entries: readonly unknown[]) {
      state.entries = entries.map(normalizeEntry).slice(0, limit)
      if (!isFiltered()) state.dockEntry = state.entries[0]
    },
    refresh,
    async loadMore() { if (state.busy || !state.nextCursor) return false; const value = await query(state.nextCursor); if (!value) return false; const items = Array.isArray(value.items) ? value.items.map(normalizeEntry) : []; state.entries = [...state.entries, ...items].slice(0, limit); state.nextCursor = text(value.nextCursor); state.malformedCount += Array.isArray(value.malformed) ? value.malformed.length : 0; state.rolledFileCount = Number(value.rolledFileCount ?? state.rolledFileCount); return true },
    pause() { state.paused = true },
    async resume() {
      state.paused = false
      state.backlogCount = 0
      if (latestWhilePaused !== undefined) state.dockEntry = normalizeEntry(latestWhilePaused)
      latestWhilePaused = undefined
      return refresh()
    },
    pushLive(entry: unknown) {
      if (state.paused) {
        state.backlogCount += 1
        latestWhilePaused = entry
        return
      }
      const log = normalizeEntry(entry)
      state.dockEntry = log
      // Filtered rows come from the log query. Keep the dock live while browsing those results.
      if (!isFiltered()) state.entries = [log, ...state.entries].slice(0, limit)
    },
    startLive,
    stopLive,
    async exportLogs(redactSensitive: boolean) { state.busy = true; state.error = ''; state.notice = ''; try { if (!api.logExport) throw new Error('当前环境不支持日志导出'); const result = await api.logExport({ kind: 'logs', redactSensitive }); if (!validResult('logExport', result)) throw new Error('服务返回格式不正确'); if (!result.ok) { state.error = result.error.message; return false } const value = record(result.value); if (value.canceled === true) { state.notice = '已取消导出'; return false } state.notice = '日志导出成功'; return true } catch (error) { state.error = error instanceof Error ? error.message : '日志导出失败'; return false } finally { state.busy = false } },
  }
  return store
}

export type LogsStore = ReturnType<typeof createLogsStore>
let singleton: LogsStore | undefined
export function getLogsStore(): LogsStore { singleton ??= createLogsStore(); return singleton }
export function resetLogsStoreForTests(): void { singleton = undefined }
