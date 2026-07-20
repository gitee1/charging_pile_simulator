import type { PileConfig } from '../../core/domain/models'
import { createGunCode, createPileCode } from '../../core/protocol/messages'
import { ConfigurationRepository } from '../persistence/configuration-repository'
import { PileRuntime } from '../runtime/pile-runtime'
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
}

export class DesktopRuntimeComposition {
  private readonly configurations: ConfigurationRepository
  private readonly runtimes = new Map<string, PileRuntime>()
  private closeFlight?: Promise<void>
  readonly commandService: RuntimeCommandService

  constructor(private readonly options: DesktopRuntimeCompositionOptions) {
    this.configurations = new ConfigurationRepository({ dataRoot: options.dataRoot })
    const ports: RuntimeCommandPorts = {
      runtimeLookup: { getPile: (pileCode) => this.runtimes.get(pileCode) },
      scenarioLookup: { getRunner: () => undefined, getMetadata: () => undefined },
    }
    this.commandService = new PublishingRuntimeCommandService(ports, () => this.publish())
  }

  readonly operationPorts = {
    batchStart: (request: Record<string, unknown>) => this.batchStart(request),
    batchStop: (request: Record<string, unknown>) => this.batchStop(request),
    platformQuery: (request: Record<string, unknown>) => this.platformQuery(request),
    effectiveBillingQuery: (request: Record<string, unknown>) => this.effectiveBillingQuery(request),
    orderQuery: (request: Record<string, unknown>) => ({ orderId: String(request.orderId), status: 'pending', modelCode: '0001', clockOffsetMs: 0, retryCount: 0 }),
    manualResend: () => ({ accepted: true, status: 'accepted' }),
  }

  async batchStart(request: Record<string, unknown>): Promise<{ started: string[] }> {
    const pileIds = Array.isArray(request.pileIds) ? request.pileIds.map(String) : []
    const configs = await this.configurations.list()
    for (const pileId of pileIds) {
      if (this.runtimes.has(pileId)) continue
      const config = configs.find(({ pileCode }) => pileCode === pileId)
      if (!config) throw new Error(`Pile not found: ${pileId}`)
      const runtime = this.createRuntime(config)
      this.runtimes.set(pileId, runtime)
      try { await runtime.start() } catch (error) { this.runtimes.delete(pileId); await runtime.stop().catch(() => undefined); throw error }
    }
    await this.publish()
    return { started: pileIds }
  }

  async batchStop(request: Record<string, unknown>): Promise<{ stopped: string[] }> {
    const pileIds = Array.isArray(request.pileIds) ? request.pileIds.map(String) : []
    for (const pileId of pileIds) { const runtime = this.runtimes.get(pileId); if (!runtime) continue; this.runtimes.delete(pileId); await runtime.stop() }
    await this.publish()
    return { stopped: pileIds }
  }

  platformQuery(request: Record<string, unknown>): Record<string, unknown> {
    const pileId = String(request.pileId); const runtime = this.runtimes.get(pileId)
    return { pileCode: pileId, ...(runtime?.platformSettingsSnapshot() ?? { workAllowed: true, ratedPowerPercent: 100, history: [], balances: [] }) }
  }

  effectiveBillingQuery(request: Record<string, unknown>): Record<string, unknown> {
    const pileId = String(request.pileId); const runtime = this.runtimes.get(pileId); const settings = runtime?.platformSettingsSnapshot()
    return { pileCode: pileId, localModelCode: '0001', effectiveModelCode: String(settings?.billingModel.modelCode ?? '0001') }
  }

  async snapshot(): Promise<{ piles: unknown[] }> {
    const configs = await this.configurations.list()
    return { piles: configs.map((config) => { const runtime = this.runtimes.get(config.pileCode); const live = runtime?.snapshot(); return { ...config, id: config.pileCode, status: runtime ? 'RUNNING' : 'STOPPED', connected: Boolean(runtime), loggedIn: Boolean(runtime), guns: live ? cleanJson(live.guns) : Array.from({ length: config.gunCount }, (_, index) => ({ gunCode: String(index + 1).padStart(2, '0'), phase: 'idle', atHome: true, pluggedIn: false, faults: [], actions: {} })) } }) }
  }

  close(): Promise<void> {
    if (this.closeFlight) return this.closeFlight
    this.closeFlight = Promise.allSettled([...this.runtimes.values()].map((runtime) => runtime.stop())).then((results) => { this.runtimes.clear(); const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(({ reason }) => reason); if (failures.length) throw new AggregateError(failures, 'Desktop runtimes failed to close') })
    return this.closeFlight
  }

  private createRuntime(config: PileConfig): PileRuntime {
    return new PileRuntime({ pileCode: createPileCode(config.pileCode), pileType: config.pileType, gunCodes: Array.from({ length: config.gunCount }, (_, index) => createGunCode(String(index + 1).padStart(2, '0'))), billingModel, host: config.host, port: config.port, ratedPowerWatts: decimalKilowattsToWatts(config.ratedPowerKw), disconnectPolicy: config.disconnectPolicy })
  }

  private async publish(): Promise<void> { await this.options.publish?.(await this.snapshot()) }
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
