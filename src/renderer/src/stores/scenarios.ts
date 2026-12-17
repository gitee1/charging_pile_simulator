import { reactive } from 'vue'

import type { ScenarioFault, ScenarioScope, ScenarioTarget } from '../../../core/domain/scenario-fault'
import type { Operation, OperationResult, RequestOf } from '../../../shared/ipc-contract'

export interface BmsDraft {
  bmsReportIntervalSeconds: number
  handshake: {
    bmsProtocolVersion: string; batteryType: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 255
    ratedCapacityTenthsAh: string; ratedTotalVoltageTenths: string; manufacturer: string; batteryPackSerial: string
    manufactureYear: number; manufactureMonth: number; manufactureDay: number; chargeCount: string; property: 0 | 1
    vin: string; softwareVersion: string
  }
  parameters: {
    maxCellVoltageHundredths: string; maxChargeCurrentTenths: string; nominalEnergyTenths: string
    maxTotalVoltageTenths: string; maxTemperatureCelsius: number; socTenthsPercent: string; currentBatteryVoltageRaw: string
  }
  demand: { requestedVoltageTenths: string; requestedCurrentTenths: string; chargingMode: 1 | 2 }
}

export interface ScenarioDraft {
  id: string; name: string; pileType: 'AC' | 'DC' | 'BOTH'; mode: 'AUTO' | 'MANUAL'; powerMode: 'POWER' | 'VOLTAGE_CURRENT'
  powerKw: string; voltageV: string; currentA: string; batteryCapacityKwh: string; batteryTemperatureCelsius: number
  realtimeReportIntervalSeconds: number; bms: BmsDraft | null; initialSoc: number; targetSoc: number
  speed: 1 | 10 | 60 | 3600; endCondition: 'NONE' | 'SOC' | 'ENERGY' | 'AMOUNT' | 'DURATION'; endTarget: string
}

export interface ScenarioProgress {
  readonly currentStage: string; readonly nextStage?: string
  readonly currentInterval: readonly string[]; readonly nextOrder: readonly string[]
  readonly mode?: 'AUTO' | 'MANUAL'
}

const DEFAULT_BMS: BmsDraft = {
  bmsReportIntervalSeconds: 15,
  handshake: {
    bmsProtocolVersion: '010000', batteryType: 1, ratedCapacityTenthsAh: '1000', ratedTotalVoltageTenths: '7500',
    manufacturer: 'SIM1', batteryPackSerial: '00000001', manufactureYear: 2026, manufactureMonth: 1, manufactureDay: 1,
    chargeCount: '1', property: 0, vin: 'SIMULATOR00000001', softwareVersion: '0000000000000001',
  },
  parameters: {
    maxCellVoltageHundredths: '420', maxChargeCurrentTenths: '1600', nominalEnergyTenths: '1000',
    maxTotalVoltageTenths: '8000', maxTemperatureCelsius: 60, socTenthsPercent: '200', currentBatteryVoltageRaw: '7000',
  },
  demand: { requestedVoltageTenths: '7500', requestedCurrentTenths: '1600', chargingMode: 1 },
}

export function createDefaultBms(): BmsDraft { return structuredClone(DEFAULT_BMS) }
export function cloneScenario(value: ScenarioDraft): ScenarioDraft { return JSON.parse(JSON.stringify(value)) as ScenarioDraft }
export function createDefaultScenario(pileType: 'AC' | 'DC'): ScenarioDraft {
  return {
    id: `${pileType.toLowerCase()}-scenario`, name: pileType === 'AC' ? '交流正常充电' : '直流正常充电', pileType,
    mode: 'AUTO', powerMode: pileType === 'AC' ? 'POWER' : 'VOLTAGE_CURRENT', powerKw: pileType === 'AC' ? '7' : '120',
    voltageV: pileType === 'AC' ? '220.0' : '750.0', currentA: pileType === 'AC' ? '32.0' : '160.0',
    batteryCapacityKwh: pileType === 'AC' ? '60' : '100', batteryTemperatureCelsius: pileType === 'AC' ? 25 : 30,
    realtimeReportIntervalSeconds: 15, bms: pileType === 'AC' ? null : createDefaultBms(), initialSoc: 20, targetSoc: 80,
    speed: 1, endCondition: 'SOC', endTarget: '80',
  }
}

type ScenarioApi = Partial<{ [O in Operation]: (request: RequestOf<O>) => Promise<OperationResult<unknown>> }>
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const validResult = (operation: string, value: unknown): value is OperationResult<unknown> => {
  const result = record(value)
  return result.contractVersion === 'v1' && result.operation === operation && typeof result.ok === 'boolean'
}
const rendererApi = (): ScenarioApi => typeof window !== 'undefined' && window.ykc ? window.ykc : {}

const STATUS_LABELS: Readonly<Record<string, string>> = { applied: '已应用', queued: '已排队', partial: '部分完成', rejected: '已拒绝', accepted: '已接受' }

export function createScenariosStore(api: ScenarioApi = rendererApi()) {
  const state = reactive({ templates: [] as ScenarioDraft[], busy: false, error: '', notice: '', noticeType: 'success' as 'success' | 'warning' | 'info', progress: {} as Record<string, ScenarioProgress> })

  const call = async <O extends Operation>(operation: O, request: RequestOf<O>): Promise<unknown | null> => {
    state.busy = true; state.error = ''; state.notice = ''; state.noticeType = 'success'
    try {
      const method = api[operation] as ((input: RequestOf<O>) => Promise<unknown>) | undefined
      if (!method) throw new Error('当前环境不支持该操作')
      const result = await method(request)
      if (!validResult(operation, result)) throw new Error('服务返回格式不正确')
      if (!result.ok) { state.error = result.error.message || '操作失败'; return null }
      const value = record(result.value)
      if (value.accepted === false || value.status === 'rejected') { state.error = String(value.reason ?? '当前状态不允许执行该操作'); return null }
      const status = typeof value.status === 'string' ? value.status : ''
      if (status) {
        state.notice = `${STATUS_LABELS[status] ?? status}${value.reason ? `：${value.reason}` : ''}`
        state.noticeType = status === 'partial' ? 'warning' : status === 'queued' ? 'info' : 'success'
      }
      return result.value
    } catch (error) { state.error = error instanceof Error ? error.message : '操作失败'; return null } finally { state.busy = false }
  }

  const refreshTemplates = async (): Promise<boolean> => {
    const value = await call('scenarioList', { pageSize: 100 })
    const source = Array.isArray(value) ? value : Array.isArray(record(value).items) ? record(value).items as unknown[] : []
    state.templates = source.map((item) => cloneScenario(item as ScenarioDraft))
    return value !== null
  }

  return {
    get templates() { return state.templates as readonly ScenarioDraft[] },
    get busy() { return state.busy }, get error() { return state.error }, get notice() { return state.notice }, get noticeType() { return state.noticeType },
    refreshTemplates,
    async saveTemplate(scenario: ScenarioDraft) { const value = await call('scenarioSave', { scenarioId: scenario.id, scenario: cloneScenario(scenario) as unknown as Record<string, unknown> }); if (value !== null) await refreshTemplates(); return value !== null },
    async loadTemplate(id: string) { const value = await call('scenarioLoad', { scenarioId: id }); return value === null ? null : cloneScenario(value as ScenarioDraft) },
    async deleteTemplate(id: string) { const value = await call('scenarioDelete', { scenarioId: id }); if (value !== null) await refreshTemplates(); return value !== null },
    applyScenario(target: ScenarioTarget, scenarioId: string, scope: 'CURRENT_GUN' | 'ALL_SAME_TYPE') {
      return call('scenarioApply', { pileId: target.pileId, gunId: target.gunId, pileType: target.pileType, scenarioId, scope: scope === 'CURRENT_GUN' ? 'current-gun' : 'all-same-type' } as RequestOf<'scenarioApply'>).then((value) => value !== null)
    },
    pause(pileId: string) { return call('pauseScenario', { pileId }).then((value) => value !== null) },
    resume(pileId: string) { return call('resumeScenario', { pileId }).then((value) => value !== null) },
    nextStage(pileId: string, gunId: string) { return call('nextStage', { pileId, gunId }).then((value) => value !== null) },
    bmsReady(target: ScenarioTarget) { return call('bmsReady', { pileId: target.pileId, gunId: target.gunId }).then((value) => value !== null) },
    bmsAbnormal(target: ScenarioTarget, reason: 'bms-timeout' | 'charging-abort') { return call('bmsAbnormal', { pileId: target.pileId, gunId: target.gunId, reason }).then((value) => value !== null) },
    injectFault(scope: ScenarioScope, fault: ScenarioFault) { return call('injectFault', { scope, fault } as RequestOf<'injectFault'>).then((value) => value !== null) },
    setProgress(key: string, progress: ScenarioProgress) { state.progress[key] = { ...progress, currentInterval: [...progress.currentInterval], nextOrder: [...progress.nextOrder] } },
    progressFor(key: string) { return state.progress[key] ?? null },
  }
}

export type ScenariosStore = ReturnType<typeof createScenariosStore>
let singleton: ScenariosStore | undefined
export function getScenariosStore(): ScenariosStore { singleton ??= createScenariosStore(); return singleton }
export function resetScenariosStoreForTests(): void { singleton = undefined }
