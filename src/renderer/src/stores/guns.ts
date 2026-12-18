import { reactive } from 'vue'

import type { PreloadApi } from '../../../preload/api'
import type { Operation, OperationResult, RequestOf } from '../../../shared/ipc-contract'
import type { ProtocolFamily } from '../../../core/domain/pile-fields'
import { isHttpQrCodeLink, type PlatformGunQrCode } from '../../../shared/qr-code'
import { getAppStore } from './app-singleton'

export type GunOperation = 'take' | 'return' | 'plug' | 'unplug' | 'localStart' | 'localStop' | 'emergencyStop' | 'reset' | 'clearFault'
export type PileOperation = 'pileDisconnect' | 'pileRecover' | 'pileRestart'
export type DeviceFault = 'device' | 'module' | 'temperature' | 'lock'
export interface ActionAvailability { readonly enabled: boolean; readonly reason?: string }
export interface GunSnapshot {
  readonly gunCode: string
  readonly displayName?: string
  readonly qrCodeLink?: string
  readonly platformQrCode?: PlatformGunQrCode
  readonly portNo?: number
  readonly phase: string
  readonly orderStatus?: string
  readonly atHome: boolean
  readonly pluggedIn: boolean
  readonly emergencyStopped: boolean
  readonly startSource?: 'local' | 'remote' | 'card' | 'vin'
  readonly transactionId?: string
  readonly voltageV?: string
  readonly currentA?: string
  readonly powerKw?: string
  readonly instantaneousPowerW?: string
  readonly socPercent?: number
  readonly chargedEnergyKwh?: string
  readonly lossEnergyKwh?: string
  readonly amountYuan?: string
  readonly gunTemperatureCelsius?: number
  readonly batteryMaxTemperatureCelsius?: number
  readonly elapsedMinutes?: number
  readonly elapsedSeconds?: number
  readonly remainingMinutes?: number
  readonly remainingSeconds?: number
  readonly gear?: number
  readonly stopReason?: number
  readonly faults: readonly string[]
  readonly reportedAt?: string
  readonly actions: Readonly<Record<string, ActionAvailability>>
}
export interface GunPileSnapshot { readonly id: string; readonly pileCode: string; readonly pileType: 'AC' | 'DC'; readonly protocolFamily: ProtocolFamily; readonly status: string; readonly guns: readonly GunSnapshot[]; readonly activeGearPower: readonly number[] }

type GunApi = Partial<{ [O in Operation]: (request: RequestOf<O>) => Promise<OperationResult<unknown>> }>
  & Partial<Pick<PreloadApi, 'subscribe' | 'unsubscribe'>>
type SnapshotEnvelope = { revision?: unknown }
type GlobalSnapshotSelection = {
  mergeSnapshot?(snapshot: { revision: number; piles: readonly { id: string }[] }): boolean
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown): string | undefined => value === undefined || value === null || value === '' ? undefined : String(value)
const number = (value: unknown): number | undefined => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : undefined }
const fixed = (value: unknown, divisor: number, digits: number): string | undefined => { const parsed = number(value); return parsed === undefined ? undefined : (parsed / divisor).toFixed(digits) }
const beijingTime = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined
  const timestamp = typeof value === 'number' || /^\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value))
  if (!Number.isFinite(timestamp)) return text(value)
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return text(value)
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '00'
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`
}

function extractPiles(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  const outer = record(value)
  if (Array.isArray(outer.piles)) return outer.piles
  const nested = record(outer.piles)
  return Array.isArray(nested.piles) ? nested.piles : []
}

function normalizeActions(value: unknown): Readonly<Record<string, ActionAvailability>> {
  return Object.freeze(Object.fromEntries(Object.entries(record(value)).map(([key, entry]) => {
    const source = record(entry)
    return [key, Object.freeze({ enabled: source.enabled !== false, ...(text(source.reason) ? { reason: text(source.reason) } : {}) })]
  })))
}

function twoWheelPhase(value: unknown): string {
  const status = number(value)
  return status === 1 ? 'charging' : status === 3 ? 'output-fault' : status === 4 ? 'lock-fault' : status === 0xff ? 'no-port' : 'idle'
}

function normalizeGun(value: unknown, index: number, protocolFamily: ProtocolFamily): GunSnapshot {
  const source = record(value)
  const twoWheel = protocolFamily === 'TWO_WHEEL'
  const portNo = twoWheel ? number(source.portNo) : undefined
  const rawFaults = Array.isArray(source.faults) ? source.faults.map(String) : text(source.fault) ? [String(source.fault)] : []
  const elapsedMilliseconds = number(source.elapsedMilliseconds)
  const rawOrderNo = text(source.orderNo)
  const orderNo = rawOrderNo === '0000000000000000' ? undefined : rawOrderNo
  const transactionId = text(source.transactionId) ?? orderNo
  const instantaneousPowerW = twoWheel ? fixed(source.instantaneousPower, 10, 1) : undefined
  const chargedEnergyKwh = twoWheel ? fixed(source.chargedEnergy, 1000, 3) : fixed(source.energyTenThousandths, 10000, 4)
  const amountYuan = twoWheel ? fixed(source.amount, 100, 2) : fixed(source.amountTenThousandths, 10000, 4)
  const phase = text(source.phase) ?? (twoWheel ? twoWheelPhase(source.status) : 'idle')
  const twoWheelOrderStatus = phase === 'charging' ? 'active' : phase === 'settlement-pending' ? 'pending' : undefined
  const orderStatus = text(source.orderStatus) ?? (twoWheel && orderNo ? twoWheelOrderStatus : undefined)
  const reportedAt = beijingTime(source.reportedAt ?? (twoWheel ? undefined : source.at))
  const platformQr = record(source.platformQrCode)
  const platformQrCode = !twoWheel && (platformQr.qrType === 0 || platformQr.qrType === 1) &&
    typeof platformQr.link === 'string' && isHttpQrCodeLink(platformQr.link) &&
    typeof platformQr.receivedAt === 'number' && Number.isFinite(platformQr.receivedAt)
    ? Object.freeze({ link: platformQr.link, qrType: platformQr.qrType, receivedAt: platformQr.receivedAt })
    : undefined
  return Object.freeze({
    gunCode: String(source.gunCode ?? (twoWheel ? source.portNo : source.id) ?? index + 1).padStart(2, '0'),
    ...(portNo !== undefined && Number.isInteger(portNo) && portNo >= 1 && portNo <= 255 ? { portNo } : {}),
    phase,
    ...(orderStatus ? { orderStatus } : {}),
    atHome: twoWheel ? false : source.atHome === true || source.gunAtHome === 1,
    pluggedIn: twoWheel ? false : source.pluggedIn === true || source.pluggedIn === 1,
    emergencyStopped: source.emergencyStopped === true || source.emergencyStopped === 1,
    ...(text(source.displayName) ? { displayName: text(source.displayName) } : {}),
    ...(source.startSource === 'local' || source.startSource === 'remote' || source.startSource === 'card' || source.startSource === 'vin' ? { startSource: source.startSource } : {}),
    ...(transactionId ? { transactionId } : {}),
    ...(text(source.qrCodeLink) ? { qrCodeLink: text(source.qrCodeLink) } : {}),
    ...(platformQrCode ? { platformQrCode } : {}),
    ...(twoWheel ? {} : text(source.voltageV) ? { voltageV: text(source.voltageV) } : fixed(source.outputVoltageTenths, 10, 1) ? { voltageV: fixed(source.outputVoltageTenths, 10, 1) } : {}),
    ...(twoWheel ? {} : text(source.currentA) ? { currentA: text(source.currentA) } : fixed(source.outputCurrentTenths, 10, 1) ? { currentA: fixed(source.outputCurrentTenths, 10, 1) } : {}),
    ...(twoWheel ? {} : text(source.powerKw) ? { powerKw: text(source.powerKw) } : fixed(source.effectivePowerWatts, 1000, 3) ? { powerKw: fixed(source.effectivePowerWatts, 1000, 3) } : {}),
    ...(instantaneousPowerW ? { instantaneousPowerW } : {}),
    ...(number(source.socPercent) !== undefined ? { socPercent: number(source.socPercent) } : {}),
    ...(text(source.chargedEnergyKwh) ? { chargedEnergyKwh: text(source.chargedEnergyKwh) } : chargedEnergyKwh ? { chargedEnergyKwh } : {}),
    ...(text(source.lossEnergyKwh) ? { lossEnergyKwh: text(source.lossEnergyKwh) } : fixed(source.lossEnergyTenThousandths, 10000, 4) ? { lossEnergyKwh: fixed(source.lossEnergyTenThousandths, 10000, 4) } : {}),
    ...(text(source.amountYuan) ? { amountYuan: text(source.amountYuan) } : amountYuan ? { amountYuan } : {}),
    ...(number(source.gunTemperatureCelsius) !== undefined ? { gunTemperatureCelsius: number(source.gunTemperatureCelsius) } : {}),
    ...(number(source.batteryMaxTemperatureCelsius) !== undefined ? { batteryMaxTemperatureCelsius: number(source.batteryMaxTemperatureCelsius) } : {}),
    ...(number(source.elapsedMinutes) !== undefined ? { elapsedMinutes: number(source.elapsedMinutes) } : elapsedMilliseconds !== undefined ? { elapsedMinutes: Math.floor(elapsedMilliseconds / 60000) } : {}),
    ...(number(source.elapsedSeconds) !== undefined ? { elapsedSeconds: number(source.elapsedSeconds) } : {}),
    ...(number(source.remainingMinutes) !== undefined ? { remainingMinutes: number(source.remainingMinutes) } : {}),
    ...(number(source.remainingSeconds) !== undefined ? { remainingSeconds: number(source.remainingSeconds) } : {}),
    ...(number(source.gear) !== undefined ? { gear: number(source.gear) } : {}),
    ...(number(source.stopReason) !== undefined ? { stopReason: number(source.stopReason) } : {}),
    faults: Object.freeze(rawFaults),
    ...(reportedAt ? { reportedAt } : {}),
    actions: normalizeActions(source.actions),
  })
}

function normalizePile(value: unknown): GunPileSnapshot {
  const source = record(value)
  const protocolFamily: ProtocolFamily = source.protocolFamily === 'TWO_WHEEL' ? 'TWO_WHEEL' : 'V16'
  const pileCode = String(source.pileCode ?? source.id ?? '')
  const guns = Array.isArray(source.guns) ? source.guns.map((gun, index) => normalizeGun(gun, index, protocolFamily)) : []
  const powers = source.activeGearPower
  const activeGearPower = protocolFamily === 'TWO_WHEEL' && Array.isArray(powers) && powers.every((power) => typeof power === 'number' && Number.isInteger(power) && power >= 0 && power <= 0xffff) ? powers : []
  return Object.freeze({ id: String(source.id ?? pileCode), pileCode, pileType: source.pileType === 'AC' ? 'AC' : 'DC', protocolFamily, status: String(source.status ?? 'STOPPED'), guns: Object.freeze(guns), activeGearPower: Object.freeze([...activeGearPower]) })
}

function validResult(operation: string, value: unknown): value is OperationResult<unknown> {
  const result = record(value)
  return result.contractVersion === 'v1' && result.operation === operation && typeof result.ok === 'boolean'
}

declare global { interface Window { ykc: PreloadApi } }
const rendererApi = (): GunApi => typeof window !== 'undefined' && window.ykc ? window.ykc : {}

export function createGunsStore(api: GunApi = rendererApi(), globalSelection: GlobalSnapshotSelection | undefined = getAppStore()) {
  const state = reactive({ revision: 0, piles: [] as GunPileSnapshot[], busyKey: '', error: '', notice: '' })
  let liveSubscriptionId = ''
  let liveFlight: Promise<boolean> | undefined

  const consumeSnapshot = (snapshot: unknown): boolean => {
    const revision = Number((record(snapshot) as SnapshotEnvelope).revision)
    if (!Number.isSafeInteger(revision) || revision <= state.revision) return false
    state.revision = revision
    state.piles = extractPiles(snapshot).map(normalizePile)
    globalSelection?.mergeSnapshot?.({
      revision,
      piles: state.piles.map((pile) => ({ id: pile.id })),
    })
    return true
  }

  const call = async <O extends Operation>(operation: O, request: RequestOf<O>): Promise<boolean> => {
    state.busyKey = `${operation}:${JSON.stringify(request)}`
    state.error = ''
    state.notice = ''
    try {
      const method = api[operation] as ((input: RequestOf<O>) => Promise<unknown>) | undefined
      if (!method) throw new Error('当前环境不支持该操作')
      const result = await method(request)
      if (!validResult(operation, result)) throw new Error('服务返回格式不正确')
      if (!result.ok) { state.error = result.error.message || '操作失败'; return false }
      const value = record(result.value)
      if (value.accepted === false) { state.error = text(value.reason) ?? '当前状态不允许执行该操作'; return false }
      state.notice = text(value.reason) ?? '命令已接受，等待主进程快照更新'
      await refresh()
      return true
    } catch (error) {
      state.error = error instanceof Error ? error.message : '操作失败'
      return false
    } finally { state.busyKey = '' }
  }

  const refresh = async (): Promise<boolean> => {
    const method = api.getSnapshot
    if (!method) return false
    const result = await method({})
    return validResult('getSnapshot', result) && result.ok ? consumeSnapshot(result.value) : false
  }

  const startLive = async (): Promise<boolean> => {
    if (liveSubscriptionId) return true
    if (liveFlight) return liveFlight
    if (!api.subscribe) return false
    liveFlight = (async () => {
      try {
        const result = await api.subscribe?.({}, (event) => {
          const snapshot = event && typeof event === 'object' && 'snapshot' in event ? (event as { snapshot: unknown }).snapshot : event
          if (snapshot && typeof snapshot === 'object' && 'revision' in snapshot) consumeSnapshot(snapshot)
        })
        if (!validResult('subscribe', result) || !result.ok) return false
        liveSubscriptionId = text(record(result.value).subscriptionId) ?? ''
        return liveSubscriptionId !== ''
      } finally { liveFlight = undefined }
    })()
    return liveFlight
  }

  const stopLive = async (): Promise<boolean> => {
    const id = liveSubscriptionId
    liveSubscriptionId = ''
    if (!id || !api.unsubscribe) return false
    await api.unsubscribe({ subscriptionId: id })
    return true
  }

  return {
    get revision() { return state.revision },
    get hasSnapshot() { return state.revision > 0 },
    get piles() { return state.piles as readonly GunPileSnapshot[] },
    get error() { return state.error },
    get notice() { return state.notice },
    get busy() { return Boolean(state.busyKey) },
    consumeSnapshot,
    refresh,
    startLive,
    stopLive,
    pileFor(pileCode: string) { return state.piles.find((pile) => pile.pileCode === pileCode) ?? null },
    gunsForPile(pileCode: string) { return state.piles.find((pile) => pile.pileCode === pileCode)?.guns ?? [] },
    disabledReason(gun: GunSnapshot, action: string) { const availability = gun.actions[action]; return availability?.enabled === false ? availability.reason ?? '当前状态不允许执行该操作' : '' },
    runGunAction<O extends GunOperation>(operation: O, pileId: string, gunId: string) { return call(operation, { pileId, gunId } as RequestOf<O>) },
    startByCard(pileId: string, gunId: string, card: string) { return call('startByCard', { pileId, gunId, card }) },
    startByVin(pileId: string, gunId: string, vin: string) { return call('startByVin', { pileId, gunId, vin }) },
    setTwoWheelGear(pileId: string, gunId: string, gear: number) { return call('setTwoWheelGear', { pileId, gunId, gear }) },
    injectDeviceFault(pileId: string, gunId: string, fault: DeviceFault) { return call('deviceFault', { pileId, gunId, fault }) },
    runPileAction<O extends PileOperation>(operation: O, pileId: string) { return call(operation, { pileId } as RequestOf<O>) },
  }
}

export type GunsStore = ReturnType<typeof createGunsStore>
let singleton: GunsStore | undefined
export function getGunsStore(): GunsStore { singleton ??= createGunsStore(); return singleton }
export function resetGunsStoreForTests(): void { singleton = undefined }
