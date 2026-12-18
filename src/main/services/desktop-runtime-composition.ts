import path from 'node:path'

import type { PileConfig } from '../../core/domain/models'
import type { BillRetryState } from '../../core/domain/bill-retry'
import type { ScenarioFault, ScenarioScope, ScenarioTarget } from '../../core/domain/scenario-fault'
import { createGunCode, createPileCode, createTwoWheelPileCode } from '../../core/protocol/messages'
import type { OrderListItem, OrderListPage, OrderStatus, RequestOf } from '../../shared/ipc-contract'
import { ConfigurationRepository } from '../persistence/configuration-repository'
import { JsonBillRetryRepository } from '../persistence/bill-retry-repository'
import { JsonPowerLossCheckpoints } from '../persistence/power-loss-checkpoints'
import { JsonScenarioTemplateStore } from '../persistence/scenario-template-store'
import type { SessionLog } from '../persistence/session-log'
import { PileRuntime } from '../runtime/pile-runtime'
import { TwoWheelRuntime } from '../runtime/two-wheel-runtime'
import { ScenarioRuntimeRegistry } from '../runtime/scenario-runtime-registry'
import { ScenarioRunner } from '../runtime/scenario-runner'
import { AppServiceError } from './app-service'
import { RuntimeCommandService, type RuntimeCommandPorts } from './runtime-command-service'

const billingModel = {
  modelCode: '0001' as never,
  sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
  peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
  flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
  valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
  lossPercent: 0 as never, periods: Array(48).fill(0) as never,
}

export interface DesktopRuntimeCompositionOptions {
  readonly dataRoot: string
  readonly publish?: (snapshot: { readonly piles: readonly unknown[] }) => unknown
  readonly sessionLog?: Pick<SessionLog, 'appendFrameEvent' | 'appendBusinessEvent'>
}

export class DesktopRuntimeComposition {
  private readonly configurations: ConfigurationRepository
  private readonly scenarios: JsonScenarioTemplateStore
  private readonly scenarioRuntimes = new ScenarioRuntimeRegistry()
  private readonly runtimes = new Map<string, DesktopRuntime>()
  private readonly runners = new Map<string, ScenarioRunner>()
  private readonly orderRepositories = new Map<string, JsonBillRetryRepository>()
  private readonly runnersByType = new Map<'AC' | 'DC', ScenarioRunner>()
  private readonly runnerTargetOwners = new Map<ScenarioRunner, Map<string, { target: ScenarioTarget; owners: Set<PileRuntime> }>>()
  private closeFlight?: Promise<void>
  readonly commandService: RuntimeCommandService

  constructor(private readonly options: DesktopRuntimeCompositionOptions) {
    this.configurations = new ConfigurationRepository({ dataRoot: options.dataRoot })
    this.scenarios = new JsonScenarioTemplateStore(options.dataRoot)
    const ports: RuntimeCommandPorts = {
      runtimeLookup: { getPile: (pileCode) => this.runtimes.get(pileCode) },
      scenarioLookup: {
        getRunner: (pileCode) => this.runners.get(pileCode),
        getMetadata: (pileCode, gunCode) => {
          const runtime = this.runtimes.get(pileCode)
          if (!runtime || isTwoWheelRuntime(runtime)) return undefined
          const scenario = this.runners.get(pileCode)?.scenarioFor({ pileId: pileCode, gunId: gunCode, pileType: runtime?.options.pileType ?? 'AC' })
          return runtime && scenario ? { mode: scenario.mode, pileType: runtime.options.pileType } : undefined
        },
      },
    }
    this.commandService = new PublishingRuntimeCommandService(ports, () => this.publish())
  }

  readonly operationPorts = {
    batchStart: (request: Record<string, unknown>) => this.batchStart(request),
    batchStop: (request: Record<string, unknown>) => this.batchStop(request),
    pileDisconnect: (request: Record<string, unknown>) => this.pileDisconnect(request),
    pileRecover: (request: Record<string, unknown>) => this.pileRecover(request),
    pileRestart: (request: Record<string, unknown>) => this.pileRestart(request),
    scenarioApply: (request: Record<string, unknown>) => this.scenarioApply(request),
    injectFault: (request: Record<string, unknown>) => this.injectFault(request),
    platformQuery: (request: Record<string, unknown>) => this.platformQuery(request),
    effectiveBillingQuery: (request: Record<string, unknown>) => this.effectiveBillingQuery(request),
    orderList: (request: Record<string, unknown>) => this.orderList(request),
    orderQuery: (request: Record<string, unknown>) => this.orderQuery(request),
    manualResend: (request: Record<string, unknown>) => this.manualResend(request),
  }

  async batchStart(request: Record<string, unknown>): Promise<{ started: string[] }> {
    const pileIds = Array.isArray(request.pileIds) ? request.pileIds.map(String) : []
    for (const pileId of pileIds) await this.startRuntime(pileId)
    await this.publish()
    return { started: pileIds }
  }

  async batchStop(request: Record<string, unknown>): Promise<{ stopped: string[] }> {
    const pileIds = Array.isArray(request.pileIds) ? request.pileIds.map(String) : []
    const results = await Promise.allSettled(pileIds.map((pileId) => this.stopRuntime(pileId)))
    results.push(...await Promise.allSettled([this.publish()]))
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(({ reason }) => reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'Desktop runtimes failed to stop cleanly')
    return { stopped: pileIds }
  }

  async pileDisconnect(request: Record<string, unknown>): Promise<{ accepted: true; status: 'accepted' }> {
    const pileId = String(request.pileId)
    const runtime = this.runtimes.get(pileId)
    if (runtime && !isTwoWheelRuntime(runtime)) await runtime.disconnectNetwork()
    else await this.stopRuntime(pileId)
    await this.publish()
    return { accepted: true, status: 'accepted' }
  }

  async pileRecover(request: Record<string, unknown>): Promise<{ accepted: true; status: 'accepted' }> {
    const pileId = String(request.pileId)
    const runtime = this.runtimes.get(pileId)
    if (runtime && !isTwoWheelRuntime(runtime)) await runtime.recoverNetwork()
    else await this.startRuntime(pileId)
    await this.publish()
    return { accepted: true, status: 'accepted' }
  }

  async pileRestart(request: Record<string, unknown>): Promise<{ accepted: true; status: 'accepted' }> {
    const pileId = String(request.pileId)
    await this.stopRuntime(pileId)
    await this.startRuntime(pileId)
    await this.publish()
    return { accepted: true, status: 'accepted' }
  }

  async scenarioApply(request: Record<string, unknown>): Promise<{ scenarioId: string; appliedTargets: ScenarioTarget[] }> {
    const pileId = String(request.pileId)
    const gunId = String(request.gunId)
    const pileType = request.pileType === 'DC' ? 'DC' : 'AC'
    const runtime = this.runtimes.get(pileId)
    if (!runtime) throw new Error(`Pile is not running: ${pileId}`)
    if (isTwoWheelRuntime(runtime)) throw new Error('两轮充电桩不支持汽车充电场景')
    if (runtime.options.pileType !== pileType) throw new Error('Scenario target pile type does not match the running pile')
    const gunCode = createGunCode(gunId)
    if (!runtime.guns.has(gunCode)) throw new Error(`Scenario target gun is not available: ${pileId}/${gunId}`)
    const scenario = await this.scenarios.load(String(request.scenarioId))
    if (!scenario) throw new Error(`Scenario template not found: ${String(request.scenarioId)}`)
    const target: ScenarioTarget = { pileId, gunId: gunCode, pileType }
    const runner = this.runners.get(pileId)
    if (!runner) throw new Error(`Scenario runner is not available: ${pileId}`)
    const scope: ScenarioScope = request.scope === 'all-same-type'
      ? { kind: 'ALL_SAME_TYPE', target }
      : { kind: 'CURRENT_GUN', target }
    runner.applyScenario(scenario, scope)
    const appliedTargets: ScenarioTarget[] = []
    for (const affected of runner.resolveScope(scope)) {
      let shouldStart: boolean
      try { shouldStart = runner.snapshot(affected).stopped } catch { shouldStart = true }
      if (shouldStart) await runner.start({ kind: 'CURRENT_GUN', target: affected })
      appliedTargets.push(affected)
    }
    await this.publish()
    return { scenarioId: scenario.id, appliedTargets }
  }

  async injectFault(request: Record<string, unknown>) {
    const scope = request.scope as ScenarioScope
    const target = scope.target
    const runtime = this.runtimes.get(target.pileId)
    if (!runtime) throw new Error('当前充电桩未运行')
    if (isTwoWheelRuntime(runtime)) throw new Error('两轮充电桩不支持汽车充电故障注入')
    if (runtime.options.pileType !== target.pileType) throw new Error('故障注入的桩型与当前充电桩不匹配')
    const gunCode = createGunCode(target.gunId)
    if (!runtime.guns.has(gunCode)) throw new Error('当前充电枪不存在')
    const runner = this.runners.get(target.pileId)
    if (!runner) throw new Error('场景运行器不可用')

    const normalizedScope: ScenarioScope = { ...scope, target: { ...target, gunId: gunCode } }
    const result = await runner.injectFaultWithResult(normalizedScope, request.fault as ScenarioFault)
    await this.publish()

    const rejectedAll = result.total === 0 || result.rejected === result.total
    const partial = result.rejected > 0 || (result.applied > 0 && result.queued > 0)
    const status = rejectedAll ? 'rejected' : partial ? 'partial' : result.queued > 0 ? 'queued' : 'applied'
    const counts = `已应用 ${result.applied} 枪，已排队 ${result.queued} 枪，拒绝 ${result.rejected} 枪`
    const reason = status === 'rejected'
      ? result.total === 0 ? '没有找到可注入的充电枪' : `当前状态不允许注入该故障（${counts}）`
      : status === 'queued'
        ? `故障将在下次启动场景时应用（${result.queued} 枪）`
        : status === 'partial' ? counts : undefined

    return {
      accepted: status !== 'rejected', status, ...(reason ? { reason } : {}),
      total: result.total, applied: result.applied, queued: result.queued, rejected: result.rejected,
    }
  }

  platformQuery(request: Record<string, unknown>): Record<string, unknown> {
    const pileId = String(request.pileId); const runtime = this.runtimes.get(pileId)
    return { pileCode: pileId, ...(runtime?.platformSettingsSnapshot() ?? { workAllowed: true, ratedPowerPercent: 100, history: [], balances: [] }) }
  }

  effectiveBillingQuery(request: Record<string, unknown>): Record<string, unknown> {
    const pileId = String(request.pileId); const runtime = this.runtimes.get(pileId); const settings = runtime?.platformSettingsSnapshot()
    if (runtime && isTwoWheelRuntime(runtime)) return { pileCode: pileId, protocolFamily: 'TWO_WHEEL' }
    const settingsRecord = settings && typeof settings === 'object' ? settings as Record<string, unknown> : undefined
    const model = settingsRecord?.billingModel ?? cleanJson(billingModel)
    const modelRecord = model && typeof model === 'object' ? model as Record<string, unknown> : undefined
    return { pileCode: pileId, localModelCode: '0001', effectiveModelCode: String(modelRecord?.modelCode ?? '0001'), billingModel: model }
  }

  async orderQuery(request: Record<string, unknown>): Promise<OrderRow> {
    return this.resolveOrder(request as RequestOf<'orderQuery'>)
  }

  async orderList(request: Record<string, unknown>): Promise<OrderListPage> {
    const filters = request as RequestOf<'orderList'>
    const pageSize = filters.pageSize ?? 100
    const matches = (await this.collectOrderRows()).filter((order) => matchesOrderFilters(order, filters))
    matches.sort((left, right) =>
      Number(right.status === 'active') - Number(left.status === 'active') ||
      right.createdAt - left.createdAt || left.pileId.localeCompare(right.pileId) || left.orderId.localeCompare(right.orderId),
    )
    const total = matches.length
    const page = Math.min(filters.page ?? 1, Math.max(1, Math.ceil(total / pageSize)))
    return { items: matches.slice((page - 1) * pageSize, page * pageSize), total, page }
  }

  async manualResend(request: Record<string, unknown>): Promise<{ accepted: true; status: 'accepted' }> {
    const order = await this.resolveOrder(request as RequestOf<'manualResend'>)
    if (order.resendDisabledReason) throw new AppServiceError(order.resendDisabledReason, 'ORDER_NOT_RESENDABLE')
    const runtime = this.runtimes.get(order.pileId)
    if (!runtime || !await runtime.manualResendBill(order.orderId)) {
      throw new AppServiceError('订单状态已变化，刷新后可查看最新状态', 'ORDER_NOT_RESENDABLE')
    }
    return { accepted: true, status: 'accepted' }
  }

  countChargingDevices(): number {
    let count = 0
    for (const runtime of this.runtimes.values()) {
      const charging = isTwoWheelRuntime(runtime)
        ? [...runtime.ports.values()].some((port) => port.isCharging)
        : [...runtime.guns.values()].some((gun) => gun.gunState.phase === 'charging')
      if (charging) count += 1
    }
    return count
  }

  async snapshot(): Promise<{ piles: unknown[] }> {
    const configs = await this.configurations.list()
    return {
      piles: configs.map((config) => {
        const runtime = this.runtimes.get(config.pileCode)
        const live = runtime ? snapshotRuntime(runtime) : undefined
        const gunQrCodeLinks = config.gunQrCodeLinks ?? {}
        const gunDisplayNames = config.gunDisplayNames ?? {}
        const decorateGunSnapshots = (guns: readonly unknown[]) => guns.map((gun, index) => {
          const serialized = cleanJson(gun)
          const normalized = serialized && typeof serialized === 'object' && !Array.isArray(serialized) ? serialized as Record<string, unknown> : {}
          const gunCode = String(normalized.gunCode ?? normalized.id ?? index + 1).padStart(2, '0')
          const link = gunQrCodeLinks[gunCode]
          const displayName = gunDisplayNames[gunCode]
          const platformQrCode = runtime && !isTwoWheelRuntime(runtime) ? runtime.platformQrCodeForGun(gunCode) : undefined
          return {
            ...normalized,
            ...(displayName ? { displayName } : {}),
            ...(link ? { qrCodeLink: link } : {}),
            ...(platformQrCode ? { platformQrCode } : {}),
          }
        })
        return {
          ...config,
          ...(runtime && isTwoWheelRuntime(runtime) ? { activeGearPower: runtime.activeGearPower } : {}),
          protocolFamily: config.protocolFamily ?? 'V16',
          id: config.pileCode,
          status: runtime ? 'RUNNING' : 'STOPPED',
          connected: runtime ? runtimeConnectionState(runtime).connected : false,
          loggedIn: runtime ? runtimeConnectionState(runtime).loggedIn : false,
          guns: live ? decorateGunSnapshots(live.guns) : Array.from({ length: config.protocolFamily === 'TWO_WHEEL' ? config.portCount : config.gunCount }, (_, index) => ({
            gunCode: String(index + 1).padStart(2, '0'),
            ...(gunQrCodeLinks[String(index + 1).padStart(2, '0')] ? { qrCodeLink: gunQrCodeLinks[String(index + 1).padStart(2, '0')] } : {}),
            ...(gunDisplayNames[String(index + 1).padStart(2, '0')] ? { displayName: gunDisplayNames[String(index + 1).padStart(2, '0')] } : {}),
            phase: 'idle',
            ...(config.protocolFamily === 'TWO_WHEEL' ? {} : { atHome: true, pluggedIn: false }),
            faults: [],
            actions: {},
          })),
        }
      }),
    }
  }

  close(): Promise<void> {
    if (this.closeFlight) return this.closeFlight
    for (const runtime of this.runtimes.values()) if (!isTwoWheelRuntime(runtime)) this.scenarioRuntimes.unregister(runtime)
    this.closeFlight = (async () => {
      const results = await Promise.allSettled([...this.runtimes.values()].map((runtime) => runtime.stop()))
      results.push(...await Promise.allSettled([...this.runnersByType.values()].map((runner) => runner.close())))
      results.push(...await Promise.allSettled([...this.orderRepositories.values()].map((repository) => repository.close())))
      this.runtimes.clear()
      this.runners.clear()
      this.runnersByType.clear()
      this.runnerTargetOwners.clear()
      this.orderRepositories.clear()
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(({ reason }) => reason)
      if (failures.length) throw new AggregateError(failures, 'Desktop runtimes failed to close')
    })()
    return this.closeFlight
  }

  private createRuntime(config: PileConfig, orderStorageKey: string): DesktopRuntime {
    if (config.protocolFamily === 'TWO_WHEEL') {
      const gunCodes = Array.from({ length: config.portCount }, (_, index) => createGunCode(String(index + 1).padStart(2, '0')))
      return new TwoWheelRuntime({
        pileCode: createTwoWheelPileCode(config.pileCode),
        gunCodes,
        protocolVersion: config.protocolVersion,
        host: config.host,
        port: config.port,
        moduleId: config.moduleId,
        hardwareVersion: config.hardwareVersion,
        softwareId: config.softwareId,
        softwareVersion: config.softwareVersion,
        simNumber: config.simNumber,
        signal: config.signal,
        parameters: {
          mode: config.mode,
          volume: config.volume,
          localCoinMinutes: config.localCoinMinutes,
          localCardMinutes: config.localCardMinutes,
          cardFee: config.cardFee,
          cardRefund: config.cardRefund,
          gearPower: config.gearPower,
          stageRatio: config.stageRatio,
          fullStop: config.fullStop,
          floatPower: config.floatPower,
          floatSeconds: config.floatSeconds,
          deductionSeconds: config.deductionSeconds,
          password: config.password,
          temperatureProtection: config.temperatureProtection,
          extendedGearPower: config.extendedGearPower,
          extendedStageRatio: config.extendedStageRatio,
        },
        loginTimeoutSeconds: config.loginTimeout,
        heartbeatIntervalSeconds: config.heartbeatInterval,
        reconnectDelaysSeconds: config.reconnectDelays,
        frameLog: this.options.sessionLog,
        eventLog: this.options.sessionLog,
        onRealtimeReported: () => { void this.publish().catch(() => undefined) },
      })
    }
    const gunCodes = Array.from({ length: config.gunCount }, (_, index) => createGunCode(String(index + 1).padStart(2, '0')))
    const targets = gunCodes.map((gunId) => ({ pileId: config.pileCode, gunId, pileType: config.pileType }))
    let runner = this.runnersByType.get(config.pileType)
    if (!runner) {
      runner = new ScenarioRunner({ targets: [], mode: 'MANUAL', speed: 1, runtimePort: this.scenarioRuntimes, eventLog: this.options.sessionLog })
      this.runnersByType.set(config.pileType, runner)
    }
    const ordersRoot = orderDataRoot(this.options.dataRoot, orderStorageKey)
    const runtime = new PileRuntime({
      pileCode: createPileCode(config.pileCode),
      pileType: config.pileType,
      gunCodes,
      protocolVersion: config.protocolVersion,
      billingModel,
      host: config.host,
      port: config.port,
      ratedPowerWatts: decimalKilowattsToWatts(config.ratedPowerKw),
      idleRealtimeIntervalSeconds: config.idleRealtimeInterval,
      chargingRealtimeIntervalSeconds: config.chargingRealtimeInterval,
      disconnectPolicy: config.disconnectPolicy,
      scenarioController: runner,
      billRetryRepository: new JsonBillRetryRepository(ordersRoot),
      powerLossCheckpoints: new JsonPowerLossCheckpoints(ordersRoot),
      frameLog: this.options.sessionLog,
      eventLog: this.options.sessionLog,
      onRealtimeReported: () => { void this.publish().catch(() => undefined) },
      onPlatformSettingsChanged: () => { void this.publish().catch(() => undefined) },
    })
    this.registerRunnerTargets(runner, runtime, targets)
    this.runners.set(config.pileCode, runner)
    this.scenarioRuntimes.register(runtime)
    return runtime
  }

  private async releaseRunner(runtime: PileRuntime): Promise<void> {
    const pileId = runtime.options.pileCode
    const currentRuntime = this.runtimes.get(pileId)
    const runner = runtime.options.scenarioController
    if (!runner) return
    const currentRunner = this.runners.get(pileId)
    const replacementOwnsRunner = currentRuntime && currentRuntime !== runtime && currentRunner === runner
    if (!replacementOwnsRunner && currentRunner === runner) this.runners.delete(pileId)
    this.unregisterRunnerTargets(runner, runtime)
    if ([...this.runners.values()].includes(runner)) return
    if (this.runnersByType.get(runtime.options.pileType) === runner) this.runnersByType.delete(runtime.options.pileType)
    await runner.close()
  }

  private registerRunnerTargets(runner: ScenarioRunner, runtime: PileRuntime, targets: readonly ScenarioTarget[]): void {
    let entries = this.runnerTargetOwners.get(runner)
    if (!entries) {
      entries = new Map()
      this.runnerTargetOwners.set(runner, entries)
    }
    for (const target of targets) {
      const key = `${target.pileId}\u0000${target.gunId}`
      let entry = entries.get(key)
      if (!entry) {
        entry = { target: { ...target }, owners: new Set() }
        entries.set(key, entry)
        runner.registerTargets([target])
      }
      entry.owners.add(runtime)
    }
  }

  private unregisterRunnerTargets(runner: ScenarioRunner, runtime: PileRuntime): void {
    const entries = this.runnerTargetOwners.get(runner)
    if (!entries) return
    const released: ScenarioTarget[] = []
    for (const [key, entry] of entries) {
      entry.owners.delete(runtime)
      if (entry.owners.size > 0) continue
      entries.delete(key)
      released.push(entry.target)
    }
    if (released.length > 0) runner.unregisterTargets(released)
    if (entries.size === 0) this.runnerTargetOwners.delete(runner)
  }

  private async stopRuntime(pileId: string): Promise<void> {
    const runtime = this.runtimes.get(pileId)
    if (!runtime) return
    if (this.runtimes.get(pileId) === runtime) this.runtimes.delete(pileId)
    if (!isTwoWheelRuntime(runtime)) this.scenarioRuntimes.unregister(runtime)
    const results = await Promise.allSettled([runtime.stop()])
    if (!isTwoWheelRuntime(runtime)) results.push(...await Promise.allSettled([this.releaseRunner(runtime)]))
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(({ reason }) => reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, `Desktop runtime ${pileId} failed to stop cleanly`)
  }

  private async startRuntime(pileId: string): Promise<void> {
    if (this.runtimes.has(pileId)) return
    const entry = (await this.configurations.listWithOrderStorageKeys()).find(({ config }) => config.pileCode === pileId)
    if (!entry) throw new Error(`Pile not found: ${pileId}`)
    await this.ensureOrderRepository(entry.orderStorageKey)
    if (this.runtimes.has(pileId)) return
    const runtime = this.createRuntime(entry.config, entry.orderStorageKey)
    this.runtimes.set(pileId, runtime)
    try { await runtime.start() } catch (error) {
      if (this.runtimes.get(pileId) === runtime) this.runtimes.delete(pileId)
      if (!isTwoWheelRuntime(runtime)) this.scenarioRuntimes.unregister(runtime)
      await Promise.allSettled([runtime.stop()])
      if (!isTwoWheelRuntime(runtime)) await Promise.allSettled([this.releaseRunner(runtime)])
      throw error
    }
  }

  private async resolveOrder(target: RequestOf<'orderQuery'>): Promise<OrderRow> {
    const candidates = await this.collectOrderRows(target)
    if (candidates.length === 0) throw new AppServiceError(`Order not found: ${target.orderId}`, 'NOT_FOUND')
    if (candidates.length > 1) throw new AppServiceError(`Order id is ambiguous: ${target.orderId}`, 'AMBIGUOUS_ORDER')
    return candidates[0]
  }

  private async collectOrderRows(target?: RequestOf<'orderQuery'>): Promise<OrderRow[]> {
    const rows: OrderRow[] = []
    for (const { config, orderStorageKey } of await this.configurations.listWithOrderStorageKeys()) {
      if (target?.pileId && target.pileId !== config.pileCode) continue
      const repository = await this.ensureOrderRepository(orderStorageKey)
      const runtime = this.runtimes.get(config.pileCode)
      const stored = target ? repository.read(target.orderId) : undefined
      const states = target ? (stored ? [stored] : []) : repository.list()
      const settledIds = new Set(states.map(({ transactionKey }) => transactionKey))
      for (const state of states) rows.push(settledOrderDto(config, state, runtime))
      if (runtime && isTwoWheelRuntime(runtime)) {
        rows.push(...twoWheelOrderDtos(config, runtime, target?.orderId))
      } else if (runtime) {
        for (const { gunState: gun } of runtime.guns.values()) {
          const attempt = gun.startAttempt
          if (!attempt) continue
          const orderId = attempt.transactionId.toString('hex')
          if ((target && orderId !== target.orderId) || settledIds.has(orderId)) continue
          rows.push({
            ...orderLocation(config, gun.pileCode, gun.gunCode, 'V16'),
            orderId, status: 'active', createdAt: attempt.createdAt, startAt: attempt.snapshot.startTime.getTime(),
            energyKwh: decimalUnits(attempt.snapshot.totalEnergy4, 4), amountYuan: decimalUnits(attempt.snapshot.totalAmount4, 4),
            modelCode: String(attempt.model.modelCode), clockOffsetMs: attempt.clockOffsetMs, retryCount: 0,
            resendDisabledReason: '结算后可补传',
          })
        }
      }
    }
    return rows
  }

  private async ensureOrderRepository(orderStorageKey: string): Promise<JsonBillRetryRepository> {
    let repository = this.orderRepositories.get(orderStorageKey)
    if (!repository) {
      repository = new JsonBillRetryRepository(orderDataRoot(this.options.dataRoot, orderStorageKey))
      this.orderRepositories.set(orderStorageKey, repository)
    }
    await repository.initialize()
    return repository
  }

  private async publish(): Promise<void> { await this.options.publish?.(await this.snapshot()) }
}

type DesktopRuntime = PileRuntime | TwoWheelRuntime

interface DesktopRuntimeState {
  readonly connected: boolean
  readonly loggedIn: boolean
}

interface OrderRow extends OrderListItem {
  readonly portNo?: number
  readonly chargedEnergy?: number
  readonly amount?: number
}

function orderDataRoot(dataRoot: string, pileId: string): string {
  return path.join(dataRoot, 'orders', pileId)
}

function orderLocation(config: PileConfig, pileCode: string, gunCode: string, protocolFamily: OrderRow['protocolFamily']) {
  return {
    pileId: config.pileCode, pileCode, pileName: config.displayName ?? '',
    gunCode, gunName: config.gunDisplayNames?.[gunCode] ?? '', protocolFamily,
  }
}

function settledOrderDto(config: PileConfig, state: BillRetryState, runtime?: DesktopRuntime): OrderRow {
  const { bill } = state
  const { record } = bill
  const status = orderStatus(state)
  let resendDisabledReason = resendAvailability(status, runtime)
  if (!resendDisabledReason && runtime && isTwoWheelRuntime(runtime)) resendDisabledReason = '桩当前协议与账单不一致'
  return {
    ...orderLocation(config, record.pileCode, record.gunCode, 'V16'),
    orderId: state.transactionKey, status, createdAt: bill.createdAt,
    startAt: record.startTime.getTime(), endAt: record.endTime.getTime(),
    energyKwh: decimalUnits(record.totalEnergyTenThousandths, 4), amountYuan: decimalUnits(record.totalAmountTenThousandths, 4),
    modelCode: bill.model.modelCode, clockOffsetMs: bill.clockOffsetMs,
    retryCount: Math.max(0, state.automaticAttempts - 1) + state.manualAttempts,
    ...(resendDisabledReason ? { resendDisabledReason } : {}),
  }
}

function twoWheelOrderDtos(config: PileConfig, runtime: TwoWheelRuntime, orderId?: string): OrderRow[] {
  const settled = runtime.listOrders()
  const rows: OrderRow[] = []
  for (const order of settled) {
    if (orderId && order.orderId !== orderId) continue
    let resendDisabledReason = resendAvailability(order.status, runtime)
    if (!resendDisabledReason && runtime.ports.get(order.portNo)?.retrySettlement()?.orderNo !== order.orderId) {
      resendDisabledReason = '端口已无待补传账单'
    }
    const endAt = twoWheelOrderTime(order.endTime)
    rows.push({
      ...twoWheelOrderFields(config, order),
      orderId: order.orderId, status: order.status, createdAt: order.createdAt,
      ...(endAt === undefined ? {} : { endAt }),
      ...(resendDisabledReason ? { resendDisabledReason } : {}),
      // Keep the original query fields out of paginated list DTOs.
      ...(orderId ? { portNo: order.portNo, chargedEnergy: order.chargedEnergy, amount: order.amount } : {}),
    })
  }
  const settledIds = new Set(settled.map((order) => order.orderId))
  for (const port of runtime.ports.values()) {
    if (!port.isCharging) continue
    const order = port.snapshot()
    if ((orderId && order.orderNo !== orderId) || settledIds.has(order.orderNo)) continue
    const fields = twoWheelOrderFields(config, order)
    rows.push({
      ...fields, orderId: order.orderNo, status: 'active', createdAt: fields.startAt ?? 0,
      resendDisabledReason: '结算后可补传',
      ...(orderId ? { portNo: order.portNo, chargedEnergy: order.chargedEnergy, amount: order.amount } : {}),
    })
  }
  return rows
}

function twoWheelOrderFields(config: PileConfig, order: { portNo: number; startTime: string; chargedEnergy: number; amount: number }) {
  const startAt = twoWheelOrderTime(order.startTime)
  return {
    ...orderLocation(config, config.pileCode, String(order.portNo).padStart(2, '0'), 'TWO_WHEEL'),
    ...(startAt === undefined ? {} : { startAt }),
    energyKwh: decimalUnits(order.chargedEnergy, 3), amountYuan: decimalUnits(order.amount, 2),
    modelCode: '0001', clockOffsetMs: 0, retryCount: 0,
  }
}

function twoWheelOrderTime(value: string): number | undefined {
  const parts = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value)
  if (!parts || value === '000000000000') return undefined
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number)
  return new Date(2000 + year, month - 1, day, hour, minute, second).getTime()
}

function decimalUnits(value: bigint | number, precision: number): string {
  const raw = String(value)
  const negative = raw.startsWith('-')
  const digits = (negative ? raw.slice(1) : raw).padStart(precision + 1, '0')
  return `${negative ? '-' : ''}${digits.slice(0, -precision)}.${digits.slice(-precision)}`
}

function resendAvailability(status: OrderStatus, runtime?: DesktopRuntime): string | undefined {
  if (status === 'active') return '结算后可补传'
  if (status === 'confirmed') return '平台已确认，无需补传'
  if (!runtime) return '启动桩后可补传'
  if (!runtimeConnectionState(runtime).loggedIn) return '桩登录平台后可补传'
  return undefined
}

function matchesOrderFilters(order: OrderRow, filters: RequestOf<'orderList'>): boolean {
  const contains = (keyword: string | undefined, ...values: string[]) =>
    !keyword || values.some((value) => value.toLowerCase().includes(keyword.toLowerCase()))
  const gunKeyword = filters.gunKeyword?.replace(/^0+(?=\d+$)/, '')
  const gunNumber = order.gunCode.replace(/^0+(?=\d+$)/, '')
  const startAt = order.startAt
  return contains(filters.keyword, order.orderId) &&
    contains(filters.pileKeyword, order.pileCode, order.pileName, order.pileId) &&
    (gunKeyword && /^\d+$/.test(gunKeyword) ? gunKeyword === gunNumber : contains(filters.gunKeyword, order.gunName, order.gunCode)) &&
    (!filters.status || filters.status === order.status) &&
    (filters.from === undefined || (startAt !== undefined && startAt >= filters.from)) &&
    (filters.to === undefined || (startAt !== undefined && startAt <= filters.to)) &&
    (!filters.resendable || !order.resendDisabledReason)
}

function isTwoWheelRuntime(runtime: DesktopRuntime): runtime is TwoWheelRuntime {
  return runtime instanceof TwoWheelRuntime
}

function snapshotRuntime(runtime: DesktopRuntime): { readonly guns: readonly unknown[] } {
  if (isTwoWheelRuntime(runtime)) return runtime.snapshot()
  return runtime.snapshot({ force: true }) ?? { guns: [] }
}

function runtimeConnectionState(runtime: DesktopRuntime): DesktopRuntimeState {
  if (isTwoWheelRuntime(runtime)) return { connected: runtime.connected, loggedIn: runtime.loggedIn }
  return { connected: runtime.guns.size > 0 && [...runtime.guns.values()].some((gun) => gun.gunState.connected), loggedIn: runtime.guns.size > 0 && [...runtime.guns.values()].every((gun) => gun.gunState.connected) }
}

function orderStatus(state: BillRetryState): 'pending' | 'confirmed' | 'illegal' | 'exhausted' | 'zero-energy' {
  if (state.status === 'confirmed') return 'confirmed'
  if (state.status === 'rejected') return 'illegal'
  if (state.status === 'exhausted') return 'exhausted'
  return state.bill.record.totalEnergyTenThousandths === 0n ? 'zero-energy' : 'pending'
}

class PublishingRuntimeCommandService extends RuntimeCommandService {
  constructor(ports: RuntimeCommandPorts, private readonly publishSnapshot: () => Promise<void>) { super(ports) }
  override async execute(input: unknown) { const result = await super.execute(input); await this.publishSnapshot(); return result }
}

function decimalKilowattsToWatts(value: string): bigint {
  const [integer, fraction = ''] = value.split('.')
  return BigInt(integer) * 1_000n + BigInt(fraction.padEnd(3, '0'))
}

function cleanJson(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString(10)
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex')
  if (Array.isArray(value)) return value.map(cleanJson)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, cleanJson(item)]))
  return value
}
