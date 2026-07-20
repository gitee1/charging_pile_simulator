import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'

import { createDefaultPileConfig } from '../../../src/core/domain/models'
import { ConfigurationRepository } from '../../../src/main/persistence/configuration-repository'
import { BillingModelRepository } from '../../../src/main/persistence/billing-model-repository'
import { ConfigService } from '../../../src/main/services/config-service'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe('ConfigService atomic import', () => {
  it('restores piles when scenario or billing persistence fails after pile validation', async () => {
    const dataRoot = await mkdtemp(path.join(tmpdir(), 'ykc-config-service-')); roots.push(dataRoot)
    const configurations = new ConfigurationRepository({ dataRoot })
    await configurations.create({ pileCode: '00000000000001', ...createDefaultPileConfig('DC') })
    const failingBilling = { list: async () => [], replaceAll: async () => { throw new Error('injected billing failure') } } as unknown as BillingModelRepository
    const files = { requestContent: async () => ({ content: JSON.stringify({ schemaVersion: 1, piles: [{ pileCode: '00000000000002', ...createDefaultPileConfig('DC') }], scenarios: [], rateSettings: [] }) }), requestDestination: async () => null }
    const service = new ConfigService(configurations, failingBilling, files)
    await expect(service.importConfiguration('json')).rejects.toThrow(/injected/)
    expect((await configurations.list()).map(({ pileCode }) => pileCode)).toEqual(['00000000000001'])
  })

  it('rejects ambiguous pile renames without changing order ownership', async () => {
    const dataRoot = await mkdtemp(path.join(tmpdir(), 'ykc-config-service-')); roots.push(dataRoot)
    const configurations = new ConfigurationRepository({ dataRoot })
    await configurations.create({ pileCode: '00000000000001', ...createDefaultPileConfig('DC') })
    await configurations.create({ pileCode: '00000000000002', ...createDefaultPileConfig('DC') })
    const before = await configurations.listWithOrderStorageKeys()
    const files = {
      requestContent: async () => ({
        content: JSON.stringify({
          schemaVersion: 1,
          piles: [
            { pileCode: '00000000000003', ...createDefaultPileConfig('DC') },
            { pileCode: '00000000000004', ...createDefaultPileConfig('DC') },
          ],
          scenarios: [],
          rateSettings: [],
        }),
      }),
      requestDestination: async () => null,
    }
    const service = new ConfigService(configurations, new BillingModelRepository(dataRoot), files)

    await expect(service.importConfiguration('json')).rejects.toThrow(/ambiguous.*order ownership/i)
    expect(await configurations.listWithOrderStorageKeys()).toEqual(before)
  })
})
