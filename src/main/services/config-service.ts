import { exportConfigurationJson, importConfigurationJson, importPilesCsv, configurationSchema, type PileConfig, type Configuration, type RateSetting } from '../../core/domain/models'
import { ConfigurationRepository } from '../persistence/configuration-repository'
import { BillingModelRepository } from '../persistence/billing-model-repository'
import type { ScenarioTemplateStore } from '../persistence/scenario-template-store'

export interface ApprovedConfigurationFilePort {
  requestContent(input: { readonly format: 'json' | 'csv' }): Promise<{ readonly content: string } | null>
  requestDestination(input: { readonly format: 'json' }): Promise<{ write(content: string): Promise<void> } | null>
}

export class ImportConfirmationRequiredError extends Error {
  readonly code = 'IMPORT_CONFIRMATION_REQUIRED'
  readonly details: { readonly duplicatePileCodes: readonly string[] }
  constructor(duplicatePileCodes: readonly string[]) { super('Duplicate pile codes require confirmation'); this.details = { duplicatePileCodes } }
}
export interface ConfigurationImportResult { readonly canceled: boolean; readonly piles: readonly PileConfig[] }

export class ConfigService {
  private pendingImport?: { readonly format: 'json' | 'csv'; readonly value: Configuration | readonly PileConfig[] }
  constructor(
    readonly configurations: ConfigurationRepository,
    readonly billingModels: BillingModelRepository,
    private readonly files?: ApprovedConfigurationFilePort,
    private readonly scenarios?: ScenarioTemplateStore,
  ) {}

  async importConfiguration(format: 'json' | 'csv', confirm = false): Promise<ConfigurationImportResult> {
    if (!this.files) throw new Error('Approved configuration file port is unavailable')
    if (confirm && this.pendingImport?.format === format) {
      const pending = this.pendingImport
      this.pendingImport = undefined
      return { canceled: false, piles: await this.applyImport(pending.value) }
    }
    this.pendingImport = undefined
    const approved = await this.files.requestContent({ format })
    if (!approved) return { canceled: true, piles: [] }
    if (typeof approved.content !== 'string' || approved.content.length > 5 * 1024 * 1024) throw new RangeError('Configuration input exceeds 5 MiB')
    const value = format === 'csv' ? importPilesCsv(approved.content) : importConfigurationJson(approved.content)
    const incoming = Array.isArray(value) ? value : value.piles
    const existingCodes = new Set((await this.configurations.list()).map(({ pileCode }) => pileCode))
    const duplicatePileCodes = incoming.map(({ pileCode }) => pileCode).filter((pileCode) => existingCodes.has(pileCode))
    if (duplicatePileCodes.length > 0) { this.pendingImport = { format, value }; throw new ImportConfirmationRequiredError(duplicatePileCodes) }
    return { canceled: false, piles: await this.applyImport(value) }
  }

  private async applyImport(value: Configuration | readonly PileConfig[]): Promise<readonly PileConfig[]> {
    if (Array.isArray(value)) { await this.configurations.replaceAll(value); return value }
    const configuration = value as Configuration
    const previousPiles = await this.configurations.list()
    const previousScenarios = this.scenarios ? await this.scenarios.list() : []
    const previousBilling = await this.billingModels.list()
    try {
      await this.configurations.replaceAll(configuration.piles)
      if (this.scenarios) {
        const existing = previousScenarios
        for (const scenario of existing) if (!configuration.scenarios.some((candidate) => candidate.id === scenario.id)) await this.scenarios.delete(scenario.id)
        for (const scenario of configuration.scenarios) await this.scenarios.save(scenario)
      }
      await this.billingModels.replaceAll(configuration.rateSettings.map((model) => ({ id: model.modelCode, name: model.modelCode, model })))
      return configuration.piles
    } catch (error) {
      const rollbackErrors: unknown[] = []
      try { await this.configurations.replaceAll(previousPiles) } catch (rollbackError) { rollbackErrors.push(rollbackError) }
      if (this.scenarios) {
        try {
          for (const scenario of await this.scenarios.list()) if (!previousScenarios.some((candidate) => candidate.id === scenario.id)) await this.scenarios.delete(scenario.id)
          for (const scenario of previousScenarios) await this.scenarios.save(scenario)
        } catch (rollbackError) { rollbackErrors.push(rollbackError) }
      }
      try { await this.billingModels.replaceAll(previousBilling) } catch (rollbackError) { rollbackErrors.push(rollbackError) }
      if (rollbackErrors.length > 0) throw new AggregateError([error, ...rollbackErrors], `Configuration import failed: ${error instanceof Error ? error.message : String(error)}; rollback was incomplete`, { cause: error })
      throw new Error(error instanceof Error ? error.message : String(error), { cause: error })
    }
  }

  async exportConfiguration(): Promise<boolean> {
    if (!this.files) throw new Error('Approved configuration file port is unavailable')
    const destination = await this.files.requestDestination({ format: 'json' })
    if (!destination) return false
    const presets = await this.billingModels.list()
    const value: Configuration = configurationSchema.parse({
      schemaVersion: 1,
      piles: [...await this.configurations.list()],
      scenarios: this.scenarios ? [...await this.scenarios.list()] : [],
      rateSettings: presets.map(({ model }) => model as RateSetting),
    })
    await destination.write(exportConfigurationJson(value))
    return true
  }
}
