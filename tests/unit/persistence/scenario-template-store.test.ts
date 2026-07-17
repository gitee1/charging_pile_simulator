import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { scenarioSchema } from '../../../src/core/domain/models'
import { createTask11Services } from '../../../src/main/services/task11-service'
import { JsonScenarioTemplateStore } from '../../../src/main/persistence/scenario-template-store'
import { ScenarioRunner } from '../../../src/main/runtime/scenario-runner'

const temporaryRoot = () => mkdtemp(path.join(tmpdir(), 'ykc-scenario-store-'))

describe('JsonScenarioTemplateStore', () => {
  it('provides validated CRUD with immutable full Scenario round trips', async () => {
    const root = await temporaryRoot()
    const services = await createTask11Services({ dataRoot: root })
    try {
      const ac = await services.scenarioStore.load('ac-normal')
      const dc = await services.scenarioStore.load('dc-normal')
      expect(ac).toMatchObject({
        id: 'ac-normal', powerMode: 'POWER', voltageV: '220.0', currentA: '32.0',
        batteryTemperatureCelsius: 25, realtimeReportIntervalSeconds: 15, bms: null,
      })
      expect(dc).toMatchObject({
        id: 'dc-normal', powerMode: 'VOLTAGE_CURRENT', voltageV: '750.0', currentA: '160.0',
        batteryTemperatureCelsius: 30, realtimeReportIntervalSeconds: 15,
        bms: { bmsReportIntervalSeconds: 15, handshake: { vin: 'SIMULATOR00000001' } },
      })
      const target = { pileId: 'p1', gunId: '01', pileType: 'DC' as const }
      const runner = new ScenarioRunner({ targets: [target], mode: 'MANUAL', speed: 1 })
      await runner.loadScenarioTemplate(services.scenarioStore, 'dc-normal', { kind: 'CURRENT_GUN', target })
      await runner.start({ kind: 'CURRENT_GUN', target })
      expect(runner.scenarioFor(target)).toEqual(dc)
      expect(runner.snapshot(target).stage).toBe('DC_HANDSHAKE')
      const edited = scenarioSchema.parse({ ...ac!, id: 'ac-edited', name: 'edited' })
      await services.scenarioStore.save(edited)
      edited.name = 'mutated-after-save'
      expect((await services.scenarioStore.load('ac-edited'))?.name).toBe('edited')
      expect(await services.scenarioStore.list()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'ac-normal' }), expect.objectContaining({ id: 'dc-normal' }),
        expect.objectContaining({ id: 'ac-edited' }),
      ]))
      expect(await services.scenarioStore.delete('ac-edited')).toBe(true)
      expect(await services.scenarioStore.load('ac-edited')).toBeNull()
    } finally { await services.close() }
  })

  it('rejects corrupt production templates at the load boundary', async () => {
    const root = await temporaryRoot()
    const store = new JsonScenarioTemplateStore(root)
    const services = await createTask11Services({ dataRoot: root })
    const original = await services.scenarioStore.load('ac-normal')
    await services.close()
    await store.save(scenarioSchema.parse({ ...original!, id: 'valid-copy', name: 'valid copy' }))
    const file = path.join(root, 'scenario-templates', 'valid-copy.json')
    const valid = JSON.parse(await readFile(file, 'utf8'))
    await import('node:fs/promises').then(({ writeFile }) => writeFile(file, JSON.stringify({ ...valid, speed: 0 })))
    await expect(store.load('valid-copy')).rejects.toThrow()
  })
})
