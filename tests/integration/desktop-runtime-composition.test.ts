import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { ConfigurationRepository } from '../../src/main/persistence/configuration-repository'
import { loadBundledDefaultScenarios } from '../../src/main/persistence/default-scenarios'
import { DesktopRuntimeComposition } from '../../src/main/services/desktop-runtime-composition'
import { AppService } from '../../src/main/services/app-service'
import { serializeDto } from '../../src/shared/ipc-contract'
import { FakePlatform } from './fake-platform'

describe('desktop runtime composition', () => {
  it('starts configured piles over real TCP and routes named runtime commands', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-runtime-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    await repository.create({ pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 2, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' })
    const snapshots: unknown[] = []
    const composition = new DesktopRuntimeComposition({ dataRoot: root, publish: (snapshot) => snapshots.push(snapshot) })
    try {
      await composition.batchStart({ pileIds: ['10000000000001'] })
      await platform.waitForConnections(1)
      expect(await composition.commandService.execute({ pileCode: '10000000000001', gunCode: '01', command: 'plug' })).toMatchObject({ accepted: true })
      expect(composition.platformQuery({ pileId: '10000000000001' })).toMatchObject({ pileCode: '10000000000001' })
      expect(snapshots.length).toBeGreaterThan(0)
      expect(serializeDto(await composition.snapshot())).toBeDefined()
    } finally { await composition.close(); await platform.close() }
  })

  it('publishes serializable snapshots through the real AppService operation chain', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-app-runtime-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const holder: { app?: AppService } = {}
    const composition = new DesktopRuntimeComposition({ dataRoot: root, publish: (snapshot) => holder.app?.publishSnapshot(snapshot) })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    holder.app = app
    try {
      const config = { pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 2, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      const started = await app.execute('batchStart', { pileIds: ['10000000000001'] })
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true })
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it('loads a persisted scenario into a real desktop pile runtime', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-scenario-runtime-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const holder: { app?: AppService } = {}
    const composition = new DesktopRuntimeComposition({ dataRoot: root, publish: (snapshot) => holder.app?.publishSnapshot(snapshot) })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    holder.app = app
    try {
      const config = { pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'desktop-ac' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      const baseline = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
      const scenario = { ...baseline, id: 'desktop-ac', powerKw: '5.000', voltageV: '610.0', speed: 60 as const }
      expect((await app.execute('scenarioSave', { scenarioId: scenario.id, scenario })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: [config.pileCode] })).ok).toBe(true)

      const applied = await app.execute('scenarioApply', {
        pileId: config.pileCode, gunId: '01', pileType: 'AC', scenarioId: scenario.id, scope: 'current-gun',
      })

      expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true })
      const runtimes = (composition as unknown as { runtimes: Map<string, { guns: Map<string, { liveScenario?: unknown }> }> }).runtimes
      expect(runtimes.get(config.pileCode)?.guns.get('01')?.liveScenario).toMatchObject({
        powerWatts: 5_000n, voltageTenths: 6_100n, speed: 60,
      })
    } finally { await composition.close(); await app.close(); await platform.close() }
  })
})
