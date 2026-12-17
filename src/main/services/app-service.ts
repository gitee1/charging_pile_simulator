import { parseRequest, successResult, errorResult, type Operation, type OperationResult } from '../../shared/ipc-contract'
import { RuntimeCommandService } from './runtime-command-service'
import { ConfigService, type ApprovedConfigurationFilePort } from './config-service'
import { ConfigurationRepository } from '../persistence/configuration-repository'
import { BillingModelRepository } from '../persistence/billing-model-repository'
import { ToolSettingsRepository } from '../persistence/tool-settings-repository'
import { SessionLog } from '../persistence/session-log'
import { LogQueryService } from './log-query-service'
import { mapSnapshot, type SnapshotDto } from './snapshot-mapper'
import type { PileInput } from '../../core/domain/models'
import { JsonScenarioTemplateStore } from '../persistence/scenario-template-store'
import type { ScenarioTemplateStore } from '../persistence/scenario-template-store'
import { ExportService } from '../persistence/export-service'

export interface AppServiceOptions {
  readonly dataRoot: string
  readonly sessionLog?: SessionLog
  readonly approvedFilePort?: ApprovedConfigurationFilePort
  readonly runtimeCommandService?: RuntimeCommandService
  readonly snapshotSource?: () => unknown
  readonly operationPorts?: AppServiceOperationPorts
  readonly requiredOperations?: readonly Operation[]
  readonly exportServiceFactory?: (sessionLog: SessionLog) => ExportService
  readonly exportDestinationPort?: ExportDestinationPort
}

export interface ExportDestinationPort { requestDestination(kind: 'test-bundle' | 'approved-bundle' | 'logs'): Promise<{ destination: string } | null> }
export type AppSubscriptionEvent = { readonly snapshot: SnapshotDto } | { readonly log: Record<string, unknown> }

export interface AppServiceOperationPorts {
  readonly configurationExport?: OperationPort
  readonly testBundleExport?: OperationPort
  readonly approvedBundleExport?: OperationPort
  readonly logExport?: OperationPort
  readonly batchStart?: OperationPort
  readonly batchStop?: OperationPort
  readonly pileDisconnect?: OperationPort
  readonly pileRecover?: OperationPort
  readonly pileRestart?: OperationPort
  readonly scenarioApply?: OperationPort
  readonly pauseScenario?: OperationPort
  readonly resumeScenario?: OperationPort
  readonly nextStage?: OperationPort
  readonly injectFault?: OperationPort
  readonly manualResend?: OperationPort
  readonly orderList?: OperationPort
  readonly orderQuery?: OperationPort
  readonly effectiveBillingQuery?: OperationPort
  readonly platformQuery?: OperationPort
  readonly billingPresetImport?: OperationPort
}
export type OperationPort = (request: Record<string, unknown>) => unknown | Promise<unknown>
export class AppServiceError extends Error {
  constructor(message: string, readonly code: string, readonly details?: unknown) { super(message) }
}

export class AppService {
  readonly configurations: ConfigurationRepository
  readonly billingModels: BillingModelRepository
  readonly toolSettings: ToolSettingsRepository
  readonly sessionLogPromise: Promise<SessionLog>
  readonly configService: ConfigService
  readonly scenarios: ScenarioTemplateStore
  logQueryPromise: Promise<LogQueryService>
  private readonly exportServicePromise: Promise<ExportService> | undefined
  private revision = 0
  private snapshotWriteTail = Promise.resolve()
  private snapshotPersistenceError?: unknown
  private closeFlight?: Promise<void>
  private closing = false
  readonly ready: Promise<void>
  private latest: SnapshotDto = mapSnapshot({ piles: [] }, 0)
  private readonly subscribers = new Map<string, (event: AppSubscriptionEvent) => unknown>()
  private readonly pendingSubscribers = new Map<string, (event: AppSubscriptionEvent) => unknown>()
  private logAppendUnsubscribe?: () => void

  constructor(private readonly options: AppServiceOptions) {
    for (const operation of options.requiredOperations ?? []) {
      const port = (options.operationPorts as Partial<Record<Operation, OperationPort>> | undefined)?.[operation]
      if (!port) throw new Error(`Missing AppService operation port: ${operation}`)
    }
    this.configurations = new ConfigurationRepository({ dataRoot: options.dataRoot })
    this.billingModels = new BillingModelRepository({ dataRoot: options.dataRoot })
    this.toolSettings = new ToolSettingsRepository({ dataRoot: options.dataRoot })
    this.revision = this.toolSettings.snapshotRevisionSync()
    this.latest = mapSnapshot({ piles: [] }, this.revision)
    this.scenarios = new JsonScenarioTemplateStore(options.dataRoot)
    this.configService = new ConfigService(this.configurations, this.billingModels, options.approvedFilePort, this.scenarios)
    this.sessionLogPromise = options.sessionLog
      ? Promise.resolve(options.sessionLog)
      : this.toolSettings.get().then((settings) => SessionLog.open({ dataRoot: options.dataRoot, retentionDays: settings.retentionDays }))
    this.exportServicePromise = options.exportServiceFactory ? this.sessionLogPromise.then((log) => options.exportServiceFactory?.(log) as ExportService) : undefined
    this.logQueryPromise = this.sessionLogPromise.then((log) => new LogQueryService(log))
    void this.sessionLogPromise.then((log) => {
      if (this.closing) return
      this.logAppendUnsubscribe = log.subscribeAppend(({ entry }) => this.publishSubscription({ log: entry }))
    }).catch(() => undefined)
    this.ready = this.toolSettings.getSnapshotRevision().then((revision) => { this.revision = Math.max(this.revision, revision) })
  }

  static async open(options: AppServiceOptions): Promise<AppService> { return new AppService(options) }

  async execute<O extends Operation>(operation: O, input: unknown): Promise<OperationResult<unknown>> {
    await this.ready
    const parsed = parseRequest(operation, input)
    if (!parsed.ok) return parsed
    try {
      const request = parsed.value as Record<string, unknown>
      const value = await this.dispatch(operation, request)
      const canceledImport = (operation === 'configurationImportJson' || operation === 'configurationImportCsv') && typeof value === 'object' && value !== null && 'canceled' in value && value.canceled === true
      if (!canceledImport && ['pileCreate', 'pileCopy', 'pileUpdate', 'pileDelete', 'pileReorder', 'configurationImportJson', 'configurationImportCsv'].includes(operation))
        await this.publishCurrentSnapshot()
      return successResult(operation, value)
    } catch (error) {
      const source = error instanceof Error ? error : new Error(String(error))
      const typed = error instanceof AppServiceError ? error : undefined
      const code = typed?.code ?? (typeof error === 'object' && error && 'code' in error && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : 'INTERNAL_ERROR')
      const details = typed?.details ?? (typeof error === 'object' && error && 'details' in error ? (error as { details?: unknown }).details : undefined)
      return errorResult(operation, code, userFacingErrorMessage(code, source.message), details === undefined ? { diagnostic: source.message } : { diagnostic: source.message, ...(details && typeof details === 'object' ? details : {}) })
    }
  }

  handle = this.execute.bind(this)

  // Stable named methods used by the main-process IPC boundary.
  bootstrap(request: unknown = {}) { return this.execute('bootstrap', request) }
  getSnapshotOperation(request: unknown = {}) { return this.execute('getSnapshot', request) }
  subscribeOperation(request: unknown = {}) { return this.execute('subscribe', request) }
  unsubscribeOperation(request: unknown) { return this.execute('unsubscribe', request) }
  takeGun(request: unknown) { return this.execute('take', request) }
  returnGun(request: unknown) { return this.execute('return', request) }
  plugGun(request: unknown) { return this.execute('plug', request) }
  startByCard(request: unknown) { return this.execute('startByCard', request) }
  startByVin(request: unknown) { return this.execute('startByVin', request) }
  localStart(request: unknown) { return this.execute('localStart', request) }
  setTwoWheelGear(request: unknown) { return this.execute('setTwoWheelGear', request) }
  bmsReady(request: unknown) { return this.execute('bmsReady', request) }
  bmsAbnormal(request: unknown) { return this.execute('bmsAbnormal', request) }
  pauseScenario(request: unknown) { return this.execute('pauseScenario', request) }
  resumeScenario(request: unknown) { return this.execute('resumeScenario', request) }
  exportConfiguration(request: unknown) { return this.execute('configurationExport', request) }
  exportTestBundle(request: unknown) { return this.execute('testBundleExport', request) }
  exportApprovedBundle(request: unknown) { return this.execute('approvedBundleExport', request) }
  exportLogs(request: unknown) { return this.execute('logExport', request) }
  pileList(request: unknown) { return this.execute('pileList', request) }
  pileGet(request: unknown) { return this.execute('pileGet', request) }
  pileCreate(request: unknown) { return this.execute('pileCreate', request) }
  pileCopy(request: unknown) { return this.execute('pileCopy', request) }
  pileUpdate(request: unknown) { return this.execute('pileUpdate', request) }
  pileDelete(request: unknown) { return this.execute('pileDelete', request) }
  pileReorder(request: unknown) { return this.execute('pileReorder', request) }
  configurationImportJson(request: unknown) { return this.execute('configurationImportJson', request) }
  configurationImportCsv(request: unknown) { return this.execute('configurationImportCsv', request) }
  batchStart(request: unknown) { return this.execute('batchStart', request) }
  batchStop(request: unknown) { return this.execute('batchStop', request) }
  pileDisconnect(request: unknown) { return this.execute('pileDisconnect', request) }
  pileRecover(request: unknown) { return this.execute('pileRecover', request) }
  pileRestart(request: unknown) { return this.execute('pileRestart', request) }
  unplug(request: unknown) { return this.execute('unplug', request) }
  localStop(request: unknown) { return this.execute('localStop', request) }
  emergencyStop(request: unknown) { return this.execute('emergencyStop', request) }
  reset(request: unknown) { return this.execute('reset', request) }
  deviceFault(request: unknown) { return this.execute('deviceFault', request) }
  clearFault(request: unknown) { return this.execute('clearFault', request) }
  scenarioList(request: unknown) { return this.execute('scenarioList', request) }
  scenarioSave(request: unknown) { return this.execute('scenarioSave', request) }
  scenarioLoad(request: unknown) { return this.execute('scenarioLoad', request) }
  scenarioDelete(request: unknown) { return this.execute('scenarioDelete', request) }
  scenarioApply(request: unknown) { return this.execute('scenarioApply', request) }
  nextStage(request: unknown) { return this.execute('nextStage', request) }
  injectFault(request: unknown) { return this.execute('injectFault', request) }
  billingPresetList(request: unknown) { return this.execute('billingPresetList', request) }
  billingPresetCreate(request: unknown) { return this.execute('billingPresetCreate', request) }
  billingPresetUpdate(request: unknown) { return this.execute('billingPresetUpdate', request) }
  billingPresetDelete(request: unknown) { return this.execute('billingPresetDelete', request) }
  billingPresetImport(request: unknown) { return this.execute('billingPresetImport', request) }
  effectiveBillingQuery(request: unknown) { return this.execute('effectiveBillingQuery', request) }
  platformQuery(request: unknown) { return this.execute('platformQuery', request) }
  orderList(request: unknown) { return this.execute('orderList', request) }
  orderQuery(request: unknown) { return this.execute('orderQuery', request) }
  manualResend(request: unknown) { return this.execute('manualResend', request) }
  logQuery(request: unknown) { return this.execute('logQuery', request) }
  retentionUpdate(request: unknown) { return this.execute('retentionUpdate', request) }
  retentionStatus(request: unknown) { return this.execute('retentionStatus', request) }
  testClockOffsetGet(request: unknown) { return this.execute('testClockOffsetGet', request) }
  testClockOffsetUpdate(request: unknown) { return this.execute('testClockOffsetUpdate', request) }

  getSnapshot(): SnapshotDto { return this.latest }
  subscribe(id: string, observer: (event: AppSubscriptionEvent) => unknown): void {
    this.pendingSubscribers.set(id, observer)
    void this.ready.then(() => {
      const pending = this.pendingSubscribers.get(id)
      if (pending === observer) { this.pendingSubscribers.delete(id); this.subscribers.set(id, observer) }
    })
  }
  unsubscribe(id: string): void { this.pendingSubscribers.delete(id); this.subscribers.delete(id) }
  publishSnapshot(value: unknown = this.options.snapshotSource?.() ?? { piles: [] }): SnapshotDto {
    const snapshot = mapSnapshot(value, ++this.revision)
    this.latest = snapshot
    const revision = snapshot.revision
    this.snapshotWriteTail = this.snapshotWriteTail.then(() => this.toolSettings.updateSnapshotRevision(revision)).then(() => undefined, (error) => { this.snapshotPersistenceError ??= error })
    this.publishSubscription({ snapshot })
    return snapshot
  }

  private async publishCurrentSnapshot(): Promise<SnapshotDto> {
    const value = this.options.snapshotSource
      ? await this.options.snapshotSource()
      : { piles: await this.configurations.list() }
    return this.publishSnapshot(value)
  }

  async close(): Promise<void> {
    if (this.closeFlight) return this.closeFlight
    const flight = (async () => {
      this.closing = true
      this.logAppendUnsubscribe?.()
      this.logAppendUnsubscribe = undefined
      const failures: unknown[] = []
      try { await this.snapshotWriteTail } catch (error) { failures.push(error) }
      if (this.snapshotPersistenceError) failures.push(this.snapshotPersistenceError)
      try { const log = await this.sessionLogPromise; await log.close() } catch (error) { failures.push(error) }
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'AppService close failed')
    })()
    this.closeFlight = flight
    return flight
  }

  private publishSubscription(event: AppSubscriptionEvent): void {
    for (const observer of this.subscribers.values()) { try { void Promise.resolve(observer(event)).catch(() => undefined) } catch { /* observers isolated */ } }
  }

  private async dispatch(operation: Operation, request: Record<string, unknown>): Promise<unknown> {
    const port = (this.options.operationPorts as Partial<Record<Operation, OperationPort>> | undefined)?.[operation]
    if (port) return port(request)
    switch (operation) {
      case 'bootstrap': return { snapshot: this.getSnapshot() }
      case 'getSnapshot': return this.getSnapshot()
      case 'subscribe': return { subscriptionId: `subscription-${Date.now()}-${Math.random().toString(36).slice(2)}` }
      case 'unsubscribe': this.unsubscribe(String(request.subscriptionId)); return { removed: true }
      case 'pileList': return this.configurations.list()
      case 'pileGet': return this.configurations.get(String(request.pileId))
      case 'pileCreate': return this.configurations.create(request.config as PileInput)
      case 'pileCopy': return this.configurations.copy(String(request.pileId), request.name as string)
      case 'pileUpdate': return this.configurations.update(String(request.pileId), request.config as Partial<PileInput>)
      case 'pileDelete': return this.configurations.delete(String(request.pileId))
      case 'pileReorder': return this.configurations.reorder(request.pileIds as readonly string[])
      case 'configurationImportJson': return this.configService.importConfiguration('json', request.confirm === true)
      case 'configurationImportCsv': return this.configService.importConfiguration('csv', request.confirm === true)
      case 'configurationExport': return this.configService.exportConfiguration()
      case 'testBundleExport':
      case 'approvedBundleExport':
      case 'logExport': {
        if (!this.exportServicePromise || !this.options.exportDestinationPort) throw new Error(`Operation ${operation} requires an export port`)
        const destination = await this.options.exportDestinationPort.requestDestination(operation === 'testBundleExport' ? 'test-bundle' : operation === 'approvedBundleExport' ? 'approved-bundle' : 'logs')
        if (!destination) return { canceled: true }
        await (await this.exportServicePromise).exportBundle({ destination: destination.destination, config: await this.configurations.list(), orders: [], redactSensitive: Boolean(request.redactSensitive) })
        return { exported: true }
      }
      case 'billingPresetList': return this.billingModels.list()
      case 'billingPresetCreate': return this.billingModels.create(request.preset)
      case 'billingPresetUpdate': return this.billingModels.update(String(request.presetId), request.preset as Record<string, unknown>)
      case 'billingPresetDelete': return this.billingModels.delete(String(request.presetId))
      case 'scenarioList': return this.scenarios.list()
      case 'scenarioLoad': return this.scenarios.load(String(request.scenarioId))
      case 'scenarioSave': {
        const scenario = request.scenario as Record<string, unknown>
        await this.scenarios.save({ ...(scenario && typeof scenario === 'object' ? scenario : {}), id: String(request.scenarioId ?? scenario?.id) } as never)
        return scenario
      }
      case 'scenarioDelete': return this.scenarios.delete(String(request.scenarioId))
      case 'logQuery': return (await this.logQueryPromise).query(request as never)
      case 'retentionStatus': return (await this.logQueryPromise).retentionStatus()
      case 'retentionUpdate': {
        const days = Number(request.days)
        const result = await (await this.logQueryPromise).updateRetention(days)
        await this.toolSettings.update({ retentionDays: days })
        return result
      }
      case 'testClockOffsetGet': return { offsetMs: (await this.toolSettings.get()).testClockOffsetMs }
      case 'testClockOffsetUpdate': return { offsetMs: (await this.toolSettings.update({ testClockOffsetMs: Number(request.offsetMs) })).testClockOffsetMs }
      default:
        if (this.options.runtimeCommandService) return this.options.runtimeCommandService.execute(this.toRuntimeCommand(operation, request))
        throw new Error(`Operation ${operation} is not available`)
    }
  }

  private toRuntimeCommand(operation: Operation, request: Record<string, unknown>): unknown {
    const pileCode = String(request.pileId)
    const gunCode = request.gunId === undefined ? undefined : String(request.gunId)
    if (operation === 'setTwoWheelGear') return { pileCode, gunCode, command: 'set-two-wheel-gear', gear: request.gear }
    const commandMap: Partial<Record<Operation, string>> = { take: 'take', return: 'return', plug: 'plug', unplug: 'unplug', localStart: 'local-start', localStop: 'local-stop', emergencyStop: 'emergency-stop', reset: 'reset', clearFault: 'clear-fault', pileDisconnect: 'disconnect', pileRecover: 'recover', pileRestart: 'restart', startByCard: 'start', startByVin: 'start', deviceFault: 'fault', bmsReady: 'BMS_READY', bmsAbnormal: 'BMS_ABNORMAL' }
    const command = commandMap[operation]
    if (!command) throw new Error(`Operation ${operation} is not available`)
    const fault = request.fault === 'module' ? 'module-fault' : request.fault === 'lock' ? 'electronic-lock' : request.fault === 'temperature' ? 'temperature' : 'device-fault'
    const bmsReason = request.reason === 'bms-timeout' ? 'BMS_TIMEOUT' : 'CHARGING_ABORT'
    return { pileCode, ...(gunCode ? { gunCode } : {}), command, ...(operation === 'startByCard' ? { command: 'start', method: 'card', credential: request.card } : {}), ...(operation === 'startByVin' ? { command: 'start', method: 'vin', credential: request.vin } : {}), ...(operation === 'deviceFault' ? { reason: fault } : {}), ...(operation === 'bmsAbnormal' ? { reason: bmsReason } : {}) }
  }
}

export async function createAppService(options: AppServiceOptions): Promise<AppService> { return AppService.open(options) }

function userFacingErrorMessage(code: string, message: string): string {
  if (/[\u4e00-\u9fff]/.test(message)) return message
  const messages: Record<string, string> = {
    INVALID_OPERATION: '操作不存在',
    INVALID_REQUEST: '请求参数不正确，请检查后重试',
    NOT_FOUND: '未找到指定数据',
    AMBIGUOUS_ORDER: '订单号存在冲突，请检查桩配置',
    ORDER_NOT_RESENDABLE: '订单当前不可补传',
    INTERNAL_ERROR: '操作失败，请稍后重试',
  }
  return messages[code] ?? '操作失败，请稍后重试'
}
