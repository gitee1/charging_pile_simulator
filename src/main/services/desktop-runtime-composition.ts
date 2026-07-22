import path from 'node:path'

import type { PileConfig } from '../../core/domain/models'
import type { BillRetryState } from '../../core/domain/bill-retry'
import type { ScenarioScope, ScenarioTarget } from '../../core/domain/scenario-fault'
import { createGunCode, createPileCode } from '../../core/protocol/messages'
import { ConfigurationRepository } from '../persistence/configuration-repository'
import { JsonBillRetryRepository } from '../persistence/bill-retry-repository'
import { JsonScenarioTemplateStore } from '../persistence/scenario-template-store'
import type { SessionLog } from '../persistence/session-log'
import { PileRuntime } from '../runtime/pile-runtime'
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
  private readonly runtimes = new Map<string, PileRuntime>()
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

  platformQuery(request: Record<string, unknown>): Record<string, unknown> {
    const pileId = String(request.pileId); const runtime = this.runtimes.get(pileId)
    return { pileCode: pileId, ...(runtime?.platformSettingsSnapshot() ?? { workAllowed: true, ratedPowerPercent: 100, history: [], balances: [] }) }
  }

  effectiveBillingQuery(request: Record<string, unknown>): Record<string, unknown> {
    const pileId = String(request.pileId); const runtime = this.runtimes.get(pileId); const settings = runtime?.platformSettingsSnapshot()
    const model = settings?.billingModel ?? cleanJson(billingModel)
    return { pileCode: pileId, localModelCode: '0001', effectiveModelCode: String(settings?.billingModel.modelCode ?? '0001'), billingModel: model }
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
    return settledOrderDto(order.state)
  }

  async orderList(request: Record<string, unknown>): Promise<{ items: Record<string, unknown>[] }> {
    const pageSize = Number.isFinite(Number(request.pageSize)) ? Math.max(1, Math.min(500, Number(request.pageSize))) : 100
    const active = new Map<string, Record<string, unknown>>()
    for (const runtime of this.runtimes.values()) {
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
    return { piles: configs.map((config) => { const runtime = this.runtimes.get(config.pileCode); const live = runtime?.snapshot({ force: true }); return { ...config, id: config.pileCode, status: runtime ? 'RUNNING' : 'STOPPED', connected: Boolean(runtime), loggedIn: Boolean(runtime), guns: live ? cleanJson(live.guns) : Array.from({ length: config.gunCount }, (_, index) => ({ gunCode: String(index + 1).padStart(2, '0'), phase: 'idle', atHome: true, pluggedIn: false, faults: [], actions: {} })) } }) }
  }

  close(): Promise<void> {
    if (this.closeFlight) return this.closeFlight
    for (const runtime of this.runtimes.values()) this.scenarioRuntimes.unregister(runtime)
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

  private createRuntime(config: PileConfig, orderStorageKey: string): PileRuntime {
    const gunCodes = Array.from({ length: config.gunCount }, (_, index) => createGunCode(String(index + 1).padStart(2, '0')))
    const targets = gunCodes.map((gunId) => ({ pileId: config.pileCode, gunId, pileType: config.pileType }))
    let runner = this.runnersByType.get(config.pileType)
    if (!runner) {
      runner = new ScenarioRunner({ targets: [], mode: 'MANUAL', speed: 1, runtimePort: this.scenarioRuntimes, eventLog: this.options.sessionLog })
      this.runnersByType.set(config.pileType, runner)
    }
    const runtime = new PileRuntime({ pileCode: createPileCode(config.pileCode), pileType: config.pileType, gunCodes, billingModel, host: config.host, port: config.port, ratedPowerWatts: decimalKilowattsToWatts(config.ratedPowerKw), idleRealtimeIntervalSeconds: config.idleRealtimeInterval, chargingRealtimeIntervalSeconds: config.chargingRealtimeInterval, disconnectPolicy: config.disconnectPolicy, scenarioController: runner, billRetryRepository: new JsonBillRetryRepository(orderDataRoot(this.options.dataRoot, orderStorageKey)), frameLog: this.options.sessionLog, eventLog: this.options.sessionLog, onRealtimeReported: () => { void this.publish().catch(() => undefined) }, onPlatformSettingsChanged: () => { void this.publish().catch(() => undefined) } })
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
    this.scenarioRuntimes.unregister(runtime)
    const results = await Promise.allSettled([runtime.stop()])
    results.push(...await Promise.allSettled([this.releaseRunner(runtime)]))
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
      this.scenarioRuntimes.unregister(runtime)
      await Promise.allSettled([runtime.stop()])
      await Promise.allSettled([this.releaseRunner(runtime)])
      throw error
    }
  }

  private async resolveOrder(orderId: string): Promise<ActiveOrder | SettledOrder> {
    const candidates: (ActiveOrder | SettledOrder)[] = []
    for (const [pileId, runtime] of this.runtimes) {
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

interface ActiveOrder {
  readonly kind: 'active'
  readonly pileId: string
  readonly runtime: PileRuntime
  readonly modelCode: string
  readonly clockOffsetMs: number
}

interface SettledOrder {
  readonly kind: 'settled'
  readonly pileId: string
  readonly runtime?: PileRuntime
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
