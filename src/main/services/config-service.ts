import { exportConfigurationJson, importConfigurationJson, importPilesCsv, configurationSchema, type PileConfig, type Configuration, type RateSetting } from '../../core/domain/models'
import { ConfigurationRepository } from '../persistence/configuration-repository'
import { BillingModelRepository } from '../persistence/billing-model-repository'
import type { ScenarioTemplateStore } from '../persistence/scenario-template-store'

export interface ApprovedConfigurationFilePort {
  requestContent(input: { readonly format: 'json' | 'csv' }): Promise<{ readonly content: string } | null>
  requestDestination(input: { readonly format: 'json' }): Promise<{ write(content: string): Promise<void> } | null>
}

export class ConfigService {
  constructor(
    readonly configurations: ConfigurationRepository,
    readonly billingModels: BillingModelRepository,
    private readonly files?: ApprovedConfigurationFilePort,
    private readonly scenarios?: ScenarioTemplateStore,
  ) {}

  async importConfiguration(format: 'json' | 'csv'): Promise<readonly PileConfig[]> {
    if (!this.files) throw new Error('Approved configuration file port is unavailable')
    const approved = await this.files.requestContent({ format })
    if (!approved) return []
    if (typeof approved.content !== 'string' || approved.content.length > 5 * 1024 * 1024) throw new RangeError('Configuration input exceeds 5 MiB')
    if (format === 'csv') {
      const piles = importPilesCsv(approved.content)
      await this.configurations.replaceAll(piles)
      return piles
    }
    const configuration = importConfigurationJson(approved.content)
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
