import path from 'node:path'

import type { PileConfig } from '../../core/domain/models'
import type { BillRetryState } from '../../core/domain/bill-retry'
import type { ScenarioFault, ScenarioScope, ScenarioTarget } from '../../core/domain/scenario-fault'
import { createGunCode, createPileCode, createTwoWheelPileCode } from '../../core/protocol/messages'
import { ConfigurationRepository } from '../persistence/configuration-repository'
import { JsonBillRetryRepository } from '../persistence/bill-retry-repository'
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
    await this.stopRuntime(String(request.pileId))
    await this.publish()
    return { accepted: true, status: 'accepted' }
  }

  async pileRecover(request: Record<string, unknown>): Promise<{ accepted: true; status: 'accepted' }> {
    await this.startRuntime(String(request.pileId))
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

  async orderQuery(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const orderId = String(request.orderId)
    const order = await this.resolveOrder(orderId)
    if (order.kind === 'active') return {
      orderId,
      status: 'active',
      modelCode: order.modelCode,
      clockOffsetMs: order.clockOffsetMs,
      retryCount: 0,
    }
    if (order.kind === 'two-wheel') return {
      orderId,
      status: order.order.status,
      modelCode: '0001',
      clockOffsetMs: 0,
      retryCount: 0,
      createdAt: order.order.createdAt,
      portNo: order.order.portNo,
      chargedEnergy: order.order.chargedEnergy,
      amount: order.order.amount,
    }
    return settledOrderDto(order.state)
  }

  async orderList(request: Record<string, unknown>): Promise<{ items: Record<string, unknown>[] }> {
    const pageSize = Number.isFinite(Number(request.pageSize)) ? Math.max(1, Math.min(500, Number(request.pageSize))) : 100
    const active = new Map<string, Record<string, unknown>>()
    for (const runtime of this.runtimes.values()) {
      if (isTwoWheelRuntime(runtime)) {
        for (const order of runtime.listOrders()) {
          if (order.status !== 'pending') continue
          active.set(order.orderId, {
            orderId: order.orderId,
            status: order.status,
            modelCode: '0001',
            clockOffsetMs: 0,
            retryCount: 0,
            createdAt: order.createdAt,
          })
        }
        continue
      }
      for (const gun of runtime.guns.values()) {
        const attempt = gun.gunState.startAttempt
        if (!attempt) continue
        const orderId = attempt.transactionId.toString('hex')
        active.set(orderId, {
          orderId,
          status: 'active',
          modelCode: String(attempt.model.modelCode),
          clockOffsetMs: attempt.clockOffsetMs,
          retryCount: 0,
          createdAt: attempt.createdAt,
        })
      }
    }

    const settled: Record<string, unknown>[] = []
    const configs = await this.configurations.listWithOrderStorageKeys()
    for (const { orderStorageKey } of configs) {
      const repository = await this.ensureOrderRepository(orderStorageKey)
      for (const state of repository.list()) {
        if (active.has(state.transactionKey)) continue
        settled.push(settledOrderDto(state))
      }
    }
    settled.sort((left, right) => Number(right.createdAt ?? 0) - Number(left.createdAt ?? 0))
    return { items: [...active.values(), ...settled].slice(0, pageSize) }
  }

  async manualResend(request: Record<string, unknown>): Promise<{ accepted: true; status: 'accepted' }> {
    const orderId = String(request.orderId)
    const order = await this.resolveOrder(orderId)
    if (order.kind === 'active' || !order.runtime || !await order.runtime.manualResendBill(orderId)) {
      throw new AppServiceError(`Order is not eligible for manual resend: ${orderId}`, 'ORDER_NOT_RESENDABLE')
    }
    return { accepted: true, status: 'accepted' }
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
    const runtime = new PileRuntime({ pileCode: createPileCode(config.pileCode), pileType: config.pileType, gunCodes, protocolVersion: config.protocolVersion, billingModel, host: config.host, port: config.port, ratedPowerWatts: decimalKilowattsToWatts(config.ratedPowerKw), idleRealtimeIntervalSeconds: config.idleRealtimeInterval, chargingRealtimeIntervalSeconds: config.chargingRealtimeInterval, disconnectPolicy: config.disconnectPolicy, scenarioController: runner, billRetryRepository: new JsonBillRetryRepository(orderDataRoot(this.options.dataRoot, orderStorageKey)), frameLog: this.options.sessionLog, eventLog: this.options.sessionLog, onRealtimeReported: () => { void this.publish().catch(() => undefined) }, onPlatformSettingsChanged: () => { void this.publish().catch(() => undefined) } })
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

  private async resolveOrder(orderId: string): Promise<ActiveOrder | TwoWheelActiveOrder | SettledOrder> {
    const candidates: (ActiveOrder | TwoWheelActiveOrder | SettledOrder)[] = []
    for (const [pileId, runtime] of this.runtimes) {
      if (isTwoWheelRuntime(runtime)) {
        const order = runtime.listOrders().find((candidate) => candidate.orderId === orderId)
        if (order) candidates.push({ kind: 'two-wheel', pileId, runtime, order })
        continue
      }
      for (const gun of runtime.guns.values()) {
        const attempt = gun.gunState.startAttempt
        if (attempt?.transactionId.toString('hex') === orderId) {
          candidates.push({
            kind: 'active', pileId, runtime,
            modelCode: String(attempt.model.modelCode), clockOffsetMs: attempt.clockOffsetMs,
          })
        }
      }
    }
    const configs = await this.configurations.listWithOrderStorageKeys()
    for (const { config: { pileCode }, orderStorageKey } of configs) {
      const repository = await this.ensureOrderRepository(orderStorageKey)
      const state = repository.read(orderId)
      if (state) candidates.push({ kind: 'settled', pileId: pileCode, runtime: this.runtimes.get(pileCode), state })
    }
    if (candidates.length === 0) throw new AppServiceError(`Order not found: ${orderId}`, 'NOT_FOUND')
    if (candidates.length > 1) throw new AppServiceError(`Order id is ambiguous across piles: ${orderId}`, 'AMBIGUOUS_ORDER')
    return candidates[0]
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

interface ActiveOrder {
  readonly kind: 'active'
  readonly pileId: string
  readonly runtime: PileRuntime
  readonly modelCode: string
  readonly clockOffsetMs: number
}

interface TwoWheelActiveOrder {
  readonly kind: 'two-wheel'
  readonly pileId: string
  readonly runtime: TwoWheelRuntime
  readonly order: ReturnType<TwoWheelRuntime['listOrders']>[number]
}

interface SettledOrder {
  readonly kind: 'settled'
  readonly pileId: string
  readonly runtime?: DesktopRuntime
  readonly state: BillRetryState
}

function orderDataRoot(dataRoot: string, pileId: string): string {
  return path.join(dataRoot, 'orders', pileId)
}

function settledOrderDto(state: BillRetryState): Record<string, unknown> {
  return {
    orderId: state.transactionKey,
    status: orderStatus(state),
    modelCode: state.bill.model.modelCode,
    clockOffsetMs: state.bill.clockOffsetMs,
    retryCount: Math.max(0, state.automaticAttempts - 1) + state.manualAttempts,
    createdAt: state.bill.createdAt,
  }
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
