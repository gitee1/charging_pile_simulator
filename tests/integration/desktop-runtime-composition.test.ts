import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { ConfigurationRepository } from '../../src/main/persistence/configuration-repository'
import {
  billingModelVerifyRequestCodec,
  billingModelVerifyResponseCodec,
  createGunCode,
  createPileCode,
  MessageType,
  pileStartRequestCodec,
  platformStartResponseCodec,
  remoteStartRequestCodec,
  remoteStartResponseCodec,
  remoteStopRequestCodec,
  remoteStopResponseCodec,
  transactionRecordCodec,
  workResponseCodec,
  workSettingCodec,
} from '../../src/core/protocol/messages'
import { loadBundledDefaultScenarios } from '../../src/main/persistence/default-scenarios'
import { ExportService } from '../../src/main/persistence/export-service'
import { SessionLog } from '../../src/main/persistence/session-log'
import type { PileRuntime } from '../../src/main/runtime/pile-runtime'
import type { ScenarioRunner } from '../../src/main/runtime/scenario-runner'
import { DesktopRuntimeComposition } from '../../src/main/services/desktop-runtime-composition'
import { AppService } from '../../src/main/services/app-service'
import { serializeDto } from '../../src/shared/ipc-contract'
import { FakePlatform } from './fake-platform'

type CompositionInternals = {
  readonly runtimes: Map<string, PileRuntime>
  readonly runners: Map<string, ScenarioRunner>
}

describe('desktop runtime composition', () => {
  it('makes real runtime frames queryable and exportable through the desktop app service', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-runtime-log-'))
    const destination = path.join(root, 'export')
    const platform = new FakePlatform(); const port = await platform.listen()
    const sessionLog = await SessionLog.open({ dataRoot: root })
    const composition = new DesktopRuntimeComposition({ dataRoot: root, sessionLog })
    const app = new AppService({
      dataRoot: root,
      sessionLog,
      runtimeCommandService: composition.commandService,
      operationPorts: composition.operationPorts,
      exportServiceFactory: (log) => new ExportService(log),
      exportDestinationPort: { requestDestination: async () => ({ destination }) },
    })
    try {
      const config = { pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: [config.pileCode] })).ok).toBe(true)
      await platform.waitForType(0x01)

      let outbound: Record<string, unknown>[] = []
      await vi.waitFor(async () => {
        const result = await app.execute('logQuery', { pileId: config.pileCode, type: 0x01, direction: 'out', pageSize: 100 })
        outbound = ((result as { value?: { items?: Record<string, unknown>[] } }).value?.items ?? [])
        expect(outbound).toHaveLength(1)
      })
      expect(outbound[0]).toMatchObject({ pileId: config.pileCode, direction: 'OUT', protocolFamily: 'V16', protocolVersion: 16, type: 0x01, parseResult: 'OK' })
      expect((await app.execute('logExport', { kind: 'logs', redactSensitive: false })).ok).toBe(true)
      const exportedFrames = await readFile(path.join(destination, 'frames.txt'), 'utf8')
      expect(exportedFrames).toContain('type=0x01')
      expect(exportedFrames).toContain(`hex=${String(outbound[0].hex)}`)
      expect((await app.execute('logExport', { kind: 'logs', redactSensitive: true })).ok).toBe(true)
      const maskedFrames = await readFile(path.join(destination, 'frames.txt'), 'utf8')
      expect(maskedFrames).toContain(`type=0x01`)
      expect(maskedFrames).toContain(`hex=${String(outbound[0].hex)}`)
    } finally { await closeInOrder([() => composition.close(), () => app.close(), () => platform.close()]) }
  })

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

  it('recovers a manually disconnected pile with a fresh runtime instead of reusing a closed bill repository', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-recover-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    const pileCode = '10000000000001'
    await repository.create({ pileCode, pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' })
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    try {
      expect((await app.execute('batchStart', { pileIds: [pileCode] })).ok).toBe(true)
      await platform.waitForConnections(1)
      expect(await app.execute('pileDisconnect', { pileId: pileCode })).toMatchObject({ ok: true, value: { accepted: true } })
      expect(await app.execute('pileRecover', { pileId: pileCode })).toMatchObject({ ok: true, value: { accepted: true } })
      await platform.waitForConnections(1)
      expect(await composition.snapshot()).toMatchObject({
        piles: [expect.objectContaining({ pileCode, status: 'RUNNING', connected: true })],
      })
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it('preserves card and VIN credential kinds from AppService through real TCP authorization', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-local-auth-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const sessionLog = {
      appendFrameEvent: vi.fn().mockResolvedValue(undefined),
      appendBusinessEvent: vi.fn().mockResolvedValue(undefined),
    }
    const composition = new DesktopRuntimeComposition({ dataRoot: root, sessionLog })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    const pileCode = createPileCode('10000000000001')
    const card = '0011223344556677'
    const vin = 'LSV12345678901234'
    try {
      const config = { pileCode, pileType: 'AC', ratedPowerKw: '7.000', gunCount: 2, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'desktop-local-auth' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      const baseline = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
      expect((await app.execute('scenarioSave', {
        scenarioId: 'desktop-local-auth', scenario: { ...baseline, id: 'desktop-local-auth' },
      })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: [pileCode] })).ok).toBe(true)
      expect((await app.execute('scenarioApply', {
        pileId: pileCode, gunId: '01', pileType: 'AC', scenarioId: 'desktop-local-auth', scope: 'current-gun',
      })).ok).toBe(true)
      const verify = await platform.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST)
      const verification = billingModelVerifyRequestCodec.decode(verify.body)
      platform.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        billingModelVerifyResponseCodec.encode({ pileCode, modelCode: verification.modelCode, result: 0 }))
      const runtime = (composition as unknown as CompositionInternals).runtimes.get(pileCode)!
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))

      expect(await app.plugGun({ pileId: pileCode, gunId: '01' })).toMatchObject({ ok: true, value: { accepted: true } })
      expect(await app.startByCard({ pileId: pileCode, gunId: '01', card })).toMatchObject({ ok: true, value: { accepted: true } })
      const cardFrame = await platform.waitForType(MessageType.PILE_START_REQUEST,
        ({ body }) => pileStartRequestCodec.decode(body).gunCode === '01')
      expect(pileStartRequestCodec.decode(cardFrame.body)).toMatchObject({
        pileCode, gunCode: '01', startMethod: 1, physicalCard: Buffer.from(card, 'hex'), vin: '',
      })
      await vi.waitFor(() => expect(sessionLog.appendFrameEvent).toHaveBeenCalledWith(expect.objectContaining({
        direction: 'OUT', type: MessageType.PILE_START_REQUEST,
        sensitiveRanges: [{ offset: 16, length: 8, kind: 'CARD' }, { offset: 40, length: 17, kind: 'VIN' }],
      })))
      platform.send(cardFrame.socket, cardFrame.sequence, MessageType.PLATFORM_START_RESPONSE,
        platformStartResponseCodec.encode({
          transactionId: Buffer.alloc(16, 1), pileCode, gunCode: createGunCode('01'),
          logicalCard: '0000000000000001' as never, balance: 1_000n, result: 1, failureReason: 1,
        }))

      expect(await app.plugGun({ pileId: pileCode, gunId: '02' })).toMatchObject({ ok: true, value: { accepted: true } })
      expect(await app.startByVin({ pileId: pileCode, gunId: '02', vin })).toMatchObject({ ok: true, value: { accepted: true } })
      const vinFrame = await platform.waitForType(MessageType.PILE_START_REQUEST,
        ({ body }) => pileStartRequestCodec.decode(body).gunCode === '02')
      expect(pileStartRequestCodec.decode(vinFrame.body)).toMatchObject({
        pileCode, gunCode: '02', startMethod: 3, physicalCard: Buffer.alloc(8), vin,
      })
      platform.send(vinFrame.socket, vinFrame.sequence, MessageType.PLATFORM_START_RESPONSE,
        platformStartResponseCodec.encode({
          transactionId: Buffer.alloc(16, 2), pileCode, gunCode: createGunCode('02'),
          logicalCard: '0000000000000002' as never, balance: 1_000n, result: 1, failureReason: 1,
        }))

      await vi.waitFor(() => {
        expect(runtime.guns.get(createGunCode('01'))?.gunState.phase).toBe('charging')
        expect(runtime.guns.get(createGunCode('02'))?.gunState.phase).toBe('charging')
      })
      const localStop = await app.localStop({ pileId: pileCode, gunId: '01' })
      expect(localStop, JSON.stringify(localStop)).toMatchObject({ ok: true, value: { accepted: true } })
      await platform.waitForType(MessageType.TRANSACTION_RECORD,
        ({ body }) => transactionRecordCodec.decode(body).gunCode === '01')
      expect(runtime.guns.get(createGunCode('01'))?.gunState.phase).toBe('idle')
    } finally { await composition.close(); await app.close(); await platform.close() }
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

  it('returns a live main-process gun snapshot immediately after plugging in', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-immediate-plug-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const holder: { app?: AppService } = {}
    const composition = new DesktopRuntimeComposition({ dataRoot: root, publish: (snapshot) => holder.app?.publishSnapshot(snapshot) })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    holder.app = app
    try {
      const config = { pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: ['10000000000001'] })).ok).toBe(true)

      const plugged = await app.execute('plug', { pileId: '10000000000001', gunId: '01' })
      expect(plugged, JSON.stringify(plugged)).toMatchObject({ ok: true, value: { accepted: true } })
      const snapshot = await app.execute('getSnapshot', {})
      expect(snapshot, JSON.stringify(snapshot)).toMatchObject({
        ok: true,
        value: {
          piles: {
            piles: [{
              pileCode: '10000000000001',
              guns: [{ gunCode: '01', pluggedIn: true }],
            }],
          },
        },
      })
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it('accepts emergency stop while idle and publishes the emergency-stopped gun state', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-idle-emergency-stop-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const holder: { app?: AppService } = {}
    const composition = new DesktopRuntimeComposition({ dataRoot: root, publish: (snapshot) => holder.app?.publishSnapshot(snapshot) })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    holder.app = app
    try {
      const config = { pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: ['10000000000001'] })).ok).toBe(true)

      const stopped = await app.emergencyStop({ pileId: '10000000000001', gunId: '01' })

      expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, value: { accepted: true } })
      const snapshot = await app.execute('getSnapshot', {})
      expect(snapshot, JSON.stringify(snapshot)).toMatchObject({
        ok: true,
        value: {
          piles: {
            piles: [{
              pileCode: '10000000000001',
              guns: [{ gunCode: '01', emergencyStopped: true }],
            }],
          },
        },
      })
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it.each(['remote', 'card'] as const)('publishes %s start, active order and realtime metrics into desktop gun snapshots', async (startSource) => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-charging-metrics-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const holder: { app?: AppService } = {}
    const published: unknown[] = []
    const composition = new DesktopRuntimeComposition({
      dataRoot: root,
      publish: (snapshot) => { published.push(snapshot); return holder.app?.publishSnapshot(snapshot) },
    })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    holder.app = app
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    try {
      const config = { pileCode, pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 1, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: [pileCode] })).ok).toBe(true)
      const verify = await platform.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST)
      const verification = billingModelVerifyRequestCodec.decode(verify.body)
      platform.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        billingModelVerifyResponseCodec.encode({ pileCode, modelCode: verification.modelCode, result: 0 }))
      const startedRuntime = (composition as unknown as CompositionInternals).runtimes.get(pileCode)!
      await vi.waitFor(() => expect(startedRuntime.billingModelValid).toBe(true))
      expect(await app.plugGun({ pileId: pileCode, gunId: gunCode })).toMatchObject({ ok: true, value: { accepted: true } })
      const transactionId = Buffer.alloc(16, 0x13)
      const logicalCard = '0000000000000001' as never
      if (startSource === 'remote') {
        platform.send(verify.socket, 100, MessageType.REMOTE_START_REQUEST,
          remoteStartRequestCodec.encode({
            transactionId, pileCode, gunCode, logicalCard,
            physicalCard: Buffer.alloc(8, 0x01), balance: 1_000n,
          }))
        const response = await platform.waitForType(MessageType.REMOTE_START_RESPONSE)
        expect(remoteStartResponseCodec.decode(response.body)).toMatchObject({ result: 1 })
      } else {
        expect(await app.startByCard({ pileId: pileCode, gunId: gunCode, card: '0011223344556677' })).toMatchObject({ ok: true, value: { accepted: true } })
        const start = await platform.waitForType(MessageType.PILE_START_REQUEST,
          ({ body }) => pileStartRequestCodec.decode(body).gunCode === gunCode)
        platform.send(start.socket, start.sequence, MessageType.PLATFORM_START_RESPONSE,
          platformStartResponseCodec.encode({
            transactionId, pileCode, gunCode, logicalCard, balance: 1_000n, result: 1, failureReason: 1,
          }))
      }

      const activeOrder = { gunCode, phase: 'charging', transactionId: transactionId.toString('hex'), startSource, orderStatus: 'active' }
      await vi.waitFor(async () => {
        const snapshot = await app.execute('getSnapshot', {})
        expect(snapshot, JSON.stringify(snapshot)).toMatchObject({
          ok: true,
          value: {
            piles: {
              piles: [{
                pileCode,
                guns: [{
                  ...activeOrder,
                  outputVoltageTenths: 2200,
                  outputCurrentTenths: 160,
                  effectivePowerWatts: '7000',
                  status: 3,
                  reportedAt: expect.any(String),
                }],
              }],
            },
          },
        })
      })
      await platform.waitForType(MessageType.REALTIME_DATA,
        ({ body }) => body.subarray(0, 16).equals(transactionId))
      await vi.waitFor(() => expect(published.at(-1)).toMatchObject({
        piles: [{ pileCode, guns: [activeOrder] }],
      }))

      platform.send(verify.socket, 101, MessageType.REMOTE_STOP_REQUEST,
        remoteStopRequestCodec.encode({ pileCode, gunCode }))
      const stop = await platform.waitForType(MessageType.REMOTE_STOP_RESPONSE)
      expect(remoteStopResponseCodec.decode(stop.body)).toMatchObject({ result: 1 })
      await vi.waitFor(() => {
        const snapshot = published.at(-1)
        expect(snapshot).toMatchObject({ piles: [{ pileCode, guns: [{ gunCode, phase: 'idle' }] }] })
        expect(snapshot).not.toHaveProperty('piles.0.guns.0.startSource')
        expect(snapshot).not.toHaveProperty('piles.0.guns.0.orderStatus')
      })
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it('keeps DC charging snapshots serializable when applying a scenario during an active order', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-dc-active-scenario-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const holder: { app?: AppService } = {}
    const composition = new DesktopRuntimeComposition({ dataRoot: root, publish: (snapshot) => holder.app?.publishSnapshot(snapshot) })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    holder.app = app
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    try {
      const config = { pileCode, pileType: 'DC', ratedPowerKw: '120.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 1, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      const baseline = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'DC')!
      const scenario = { ...baseline, id: 'dc-active-scenario', name: '750V/16A直流场景', powerKw: '12.000', currentA: '16.0' }
      expect((await app.execute('scenarioSave', { scenarioId: scenario.id, scenario })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: [pileCode] })).ok).toBe(true)
      const verify = await platform.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST)
      const verification = billingModelVerifyRequestCodec.decode(verify.body)
      platform.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        billingModelVerifyResponseCodec.encode({ pileCode, modelCode: verification.modelCode, result: 0 }))
      const runtime = (composition as unknown as CompositionInternals).runtimes.get(pileCode)!
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
      expect(await app.plugGun({ pileId: pileCode, gunId: gunCode })).toMatchObject({ ok: true, value: { accepted: true } })
      expect(await app.startByCard({ pileId: pileCode, gunId: gunCode, card: '0011223344556677' })).toMatchObject({ ok: true, value: { accepted: true } })
      const start = await platform.waitForType(MessageType.PILE_START_REQUEST,
        ({ body }) => pileStartRequestCodec.decode(body).gunCode === gunCode)
      platform.send(start.socket, start.sequence, MessageType.PLATFORM_START_RESPONSE,
        platformStartResponseCodec.encode({
          transactionId: Buffer.alloc(16, 0x14), pileCode, gunCode,
          logicalCard: '0000000000000001' as never, balance: 1_000n, result: 1, failureReason: 1,
        }))
      await vi.waitFor(() => expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('charging'))

      const applied = await app.execute('scenarioApply', {
        pileId: pileCode, gunId: gunCode, pileType: 'DC', scenarioId: scenario.id, scope: 'current-gun',
      })

      expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true })
      const snapshot = await app.execute('getSnapshot', {})
      expect(snapshot, JSON.stringify(snapshot)).toMatchObject({
        ok: true,
        value: {
          piles: {
            piles: [{
              pileCode,
              guns: [{
                gunCode,
                phase: 'charging',
                transactionId: Buffer.alloc(16, 0x14).toString('hex'),
                outputVoltageTenths: 7500,
                outputCurrentTenths: 160,
                effectivePowerWatts: '12000',
                status: 3,
              }],
            }],
          },
        },
      })
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it('sends a transaction record after platform remote stop for a locally started charging order', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-local-start-remote-stop-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const holder: { app?: AppService } = {}
    const composition = new DesktopRuntimeComposition({ dataRoot: root, publish: (snapshot) => holder.app?.publishSnapshot(snapshot) })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    holder.app = app
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const transactionId = Buffer.alloc(16, 0x35)
    try {
      const config = { pileCode, pileType: 'DC', ratedPowerKw: '120.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 1, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: [pileCode] })).ok).toBe(true)
      const verify = await platform.waitForType(MessageType.BILLING_MODEL_VERIFY_REQUEST)
      const verification = billingModelVerifyRequestCodec.decode(verify.body)
      platform.send(verify.socket, verify.sequence, MessageType.BILLING_MODEL_VERIFY_RESPONSE,
        billingModelVerifyResponseCodec.encode({ pileCode, modelCode: verification.modelCode, result: 0 }))
      const runtime = (composition as unknown as CompositionInternals).runtimes.get(pileCode)!
      await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))
      expect(await app.plugGun({ pileId: pileCode, gunId: gunCode })).toMatchObject({ ok: true, value: { accepted: true } })
      expect(await app.startByCard({ pileId: pileCode, gunId: gunCode, card: '0011223344556677' })).toMatchObject({ ok: true, value: { accepted: true } })
      const start = await platform.waitForType(MessageType.PILE_START_REQUEST,
        ({ body }) => pileStartRequestCodec.decode(body).gunCode === gunCode)
      platform.send(start.socket, start.sequence, MessageType.PLATFORM_START_RESPONSE,
        platformStartResponseCodec.encode({
          transactionId, pileCode, gunCode,
          logicalCard: '0000000000000001' as never, balance: 1_000n, result: 1, failureReason: 1,
        }))
      await vi.waitFor(async () => {
        const snapshot = await app.execute('getSnapshot', {})
        expect(snapshot, JSON.stringify(snapshot)).toMatchObject({
          ok: true,
          value: { piles: { piles: [{ pileCode, guns: [{ gunCode, phase: 'charging' }] }] } },
        })
      })

      platform.send(start.socket, 701, MessageType.REMOTE_STOP_REQUEST,
        remoteStopRequestCodec.encode({ pileCode, gunCode }))

      const response = await platform.waitForType(MessageType.REMOTE_STOP_RESPONSE, ({ sequence }) => sequence === 701, 5_000)
      expect(remoteStopResponseCodec.decode(response.body)).toMatchObject({ pileCode, gunCode, result: 1, failureReason: 0 })
      const bill = await platform.waitForType(MessageType.TRANSACTION_RECORD,
        ({ body }) => transactionRecordCodec.decode(body).transactionId.equals(transactionId), 5_000)
      expect(transactionRecordCodec.decode(bill.body)).toMatchObject({ pileCode, gunCode, stopReason: 0x40 })
    } finally { await composition.close(); await app.close(); await platform.close() }
  }, 15_000)

  it('returns strict platform DTOs after a real work setting with pending local settings only when present', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-platform-query-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    try {
      const config = { pileCode, pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' }
      expect((await app.execute('pileCreate', { config })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: [pileCode] })).ok).toBe(true)
      await platform.waitForType(0x01)
      platform.send(platform.socketForPile(pileCode), 52, 0x52,
        workSettingCodec.encode({ pileCode, permission: 1, powerPercent: 50 }))
      const response = await platform.waitForType(0x51, ({ sequence }) => sequence === 52)
      expect(workResponseCodec.decode(response.body).result).toBe(0)

      const effective = await app.execute('platformQuery', { pileId: pileCode })
      expect(effective, JSON.stringify(effective)).toMatchObject({
        ok: true,
        value: {
          pileCode,
          workAllowed: true,
          powerPercent: 50,
          localSettings: { effective: { ratedPowerWatts: '7000', testClockOffsetMs: 0 } },
        },
      })
      expect((effective as { value: { localSettings: object } }).value.localSettings).not.toHaveProperty('pending')

      const runtime = (composition as unknown as CompositionInternals).runtimes.get(pileCode)!
      const gun = runtime.guns.get(gunCode)!
      await gun.dispatch({ type: 'plugIn', now: Date.now() })
      await gun.dispatch({ type: 'remoteStart', now: Date.now(), request: { transactionId: Buffer.alloc(16, 1), pileCode, gunCode, logicalCard: '0000000000000001' as never, physicalCard: Buffer.alloc(8), balance: 1n } })
      runtime.updateLocalSettings({ ratedPowerWatts: 6_000n, testClockOffsetMs: 1_000 })

      expect(await app.execute('platformQuery', { pileId: pileCode })).toMatchObject({
        ok: true,
        value: { localSettings: { pending: { ratedPowerWatts: '6000', testClockOffsetMs: 1_000 } } },
      })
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

  it('keeps all same-type runtimes unchanged when one preflight rejects the scenario', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-atomic-scenario-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    try {
      const config = (pileCode: string) => ({ pileCode, pileType: 'AC' as const, ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM' as const, simNumber: '', carrier: 'OTHER' as const, host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING' as const, unpluggedStartPolicy: 'V16_WAIT_60_SECONDS' as const, billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES' as const, defaultScenarioId: 'desktop-ac' })
      for (const pileCode of ['10000000000001', '10000000000002'])
        expect((await app.execute('pileCreate', { config: config(pileCode) })).ok).toBe(true)
      const baseline = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
      const initial = { ...baseline, id: 'desktop-ac', voltageV: '610.0' }
      const pending = { ...initial, id: 'desktop-ac-next', voltageV: '720.0' }
      expect((await app.execute('scenarioSave', { scenarioId: initial.id, scenario: initial })).ok).toBe(true)
      expect((await app.execute('scenarioSave', { scenarioId: pending.id, scenario: pending })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: ['10000000000001', '10000000000002'] })).ok).toBe(true)
      expect((await app.execute('scenarioApply', { pileId: '10000000000001', gunId: '01', pileType: 'AC', scenarioId: initial.id, scope: 'all-same-type' })).ok).toBe(true)
      const { runtimes } = composition as unknown as CompositionInternals
      vi.spyOn(runtimes.get('10000000000002')!, 'canApplyScenarioSnapshots').mockReturnValue(false)

      const rejected = await app.execute('scenarioApply', {
        pileId: '10000000000001', gunId: '01', pileType: 'AC', scenarioId: pending.id, scope: 'all-same-type',
      })

      expect(rejected).toMatchObject({ ok: false })
      for (const pileId of ['10000000000001', '10000000000002']) {
        const gun = [...runtimes.get(pileId)!.guns.values()][0] as unknown as { liveScenario: { voltageTenths: bigint } }
        expect(gun.liveScenario.voltageTenths).toBe(6_100n)
      }
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it('closes the scenario runner when stopping its runtime rejects', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-stop-cleanup-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    await repository.create({ pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal' })
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    let runtime: PileRuntime | undefined
    let runner: ScenarioRunner | undefined
    let stop: ReturnType<typeof vi.spyOn> | undefined
    try {
      await composition.batchStart({ pileIds: ['10000000000001'] })
      const internals = composition as unknown as CompositionInternals
      runtime = internals.runtimes.get('10000000000001')!
      runner = internals.runners.get('10000000000001')!
      stop = vi.spyOn(runtime, 'stop').mockRejectedValueOnce(new Error('transport stop failed'))
      const close = vi.spyOn(runner, 'close')

      await expect(composition.batchStop({ pileIds: ['10000000000001'] })).rejects.toThrow('transport stop failed')

      expect(close).toHaveBeenCalledOnce()
    } finally {
      stop?.mockRestore()
      await runtime?.stop().catch(() => undefined)
      await runner?.close().catch(() => undefined)
      await composition.close(); await platform.close()
    }
  })

  it('rejects a current-gun scenario target that is absent from the selected runtime', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-invalid-scenario-target-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    await repository.create({ pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'desktop-ac' })
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    try {
      const baseline = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
      const scenario = { ...baseline, id: 'desktop-ac', voltageV: '610.0' }
      expect((await app.execute('scenarioSave', { scenarioId: scenario.id, scenario })).ok).toBe(true)
      expect((await app.execute('batchStart', { pileIds: ['10000000000001'] })).ok).toBe(true)
      const internals = composition as unknown as CompositionInternals
      const runner = internals.runners.get('10000000000001')!

      const rejected = await app.execute('scenarioApply', {
        pileId: '10000000000001', gunId: '99', pileType: 'AC', scenarioId: scenario.id, scope: 'current-gun',
      })

      expect(rejected).toMatchObject({ ok: false })
      expect(() => runner.snapshot({ pileId: '10000000000001', gunId: '99', pileType: 'AC' })).toThrow(/not running/i)
      const gun = [...internals.runtimes.get('10000000000001')!.guns.values()][0] as unknown as { liveScenario?: unknown }
      expect(gun.liveScenario).toBeUndefined()
    } finally { await composition.close(); await app.close(); await platform.close() }
  })

  it('keeps a replacement runtime registered when start overlaps the previous stop', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-runtime-replacement-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    await repository.create({ pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'desktop-ac' })
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    let oldRuntime: PileRuntime | undefined
    let stop: ReturnType<typeof vi.spyOn> | undefined
    try {
      const baseline = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
      expect((await app.execute('scenarioSave', { scenarioId: 'desktop-ac', scenario: { ...baseline, id: 'desktop-ac' } })).ok).toBe(true)
      await composition.batchStart({ pileIds: ['10000000000001'] })
      oldRuntime = (composition as unknown as CompositionInternals).runtimes.get('10000000000001')!
      let releaseStop!: () => void
      const deferredStop = new Promise<void>((resolve) => { releaseStop = resolve })
      stop = vi.spyOn(oldRuntime, 'stop').mockReturnValueOnce(deferredStop)

      const stopping = composition.batchStop({ pileIds: ['10000000000001'] })
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
      const starting = composition.batchStart({ pileIds: ['10000000000001'] })
      await vi.waitFor(() => {
        const replacement = (composition as unknown as CompositionInternals).runtimes.get('10000000000001')
        expect(replacement).toBeDefined()
        expect(replacement).not.toBe(oldRuntime)
      })
      releaseStop()
      await stopping
      await starting

      const internals = composition as unknown as CompositionInternals
      expect(internals.runtimes.get('10000000000001')).not.toBe(oldRuntime)
      expect(internals.runners.has('10000000000001')).toBe(true)
      await expect(composition.scenarioApply({ pileId: '10000000000001', gunId: '01', pileType: 'AC', scenarioId: 'desktop-ac', scope: 'current-gun' })).resolves.toMatchObject({ scenarioId: 'desktop-ac' })
    } finally {
      stop?.mockRestore()
      await oldRuntime?.stop().catch(() => undefined)
      await composition.close(); await app.close(); await platform.close()
    }
  })

  it('removes targets owned only by a replaced runtime after its deferred stop', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-runtime-target-replacement-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    await repository.create({ pileCode: '10000000000001', pileType: 'AC', ratedPowerKw: '7.000', gunCount: 2, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'desktop-ac' })
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    const app = new AppService({ dataRoot: root, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    let oldRuntime: PileRuntime | undefined
    let stop: ReturnType<typeof vi.spyOn> | undefined
    try {
      const baseline = (await loadBundledDefaultScenarios()).find(({ pileType }) => pileType === 'AC')!
      const scenario = { ...baseline, id: 'desktop-ac', voltageV: '610.0' }
      expect((await app.execute('scenarioSave', { scenarioId: scenario.id, scenario })).ok).toBe(true)
      await composition.batchStart({ pileIds: ['10000000000001'] })
      oldRuntime = (composition as unknown as CompositionInternals).runtimes.get('10000000000001')!
      let releaseStop!: () => void
      const deferredStop = new Promise<void>((resolve) => { releaseStop = resolve })
      stop = vi.spyOn(oldRuntime, 'stop').mockReturnValueOnce(deferredStop)

      const stopping = composition.batchStop({ pileIds: ['10000000000001'] })
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
      await repository.update('10000000000001', { gunCount: 1 })
      const starting = composition.batchStart({ pileIds: ['10000000000001'] })
      await vi.waitFor(() => {
        const replacement = (composition as unknown as CompositionInternals).runtimes.get('10000000000001')
        expect(replacement).toBeDefined()
        expect(replacement).not.toBe(oldRuntime)
      })
      releaseStop()
      await stopping
      await starting

      const internals = composition as unknown as CompositionInternals
      const runner = internals.runners.get('10000000000001')!
      const target = { pileId: '10000000000001', gunId: '01', pileType: 'AC' as const }
      expect(runner.resolveScope({ kind: 'ALL_SAME_TYPE', target })).toEqual([target])
      const applied = await composition.scenarioApply({ pileId: target.pileId, gunId: target.gunId, pileType: target.pileType, scenarioId: scenario.id, scope: 'all-same-type' })
      expect(applied.appliedTargets).toEqual([target])
      const gun = [...internals.runtimes.get(target.pileId)!.guns.values()][0] as unknown as { liveScenario: { voltageTenths: bigint } }
      expect(gun.liveScenario.voltageTenths).toBe(6_100n)
    } finally {
      stop?.mockRestore()
      await oldRuntime?.stop().catch(() => undefined)
      await composition.close(); await app.close(); await platform.close()
    }
  })

  it('attempts every requested runtime cleanup before reporting batch stop failures', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-desktop-batch-stop-cleanup-'))
    const platform = new FakePlatform(); const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    const config = (pileCode: string) => ({ pileCode, pileType: 'AC' as const, ratedPowerKw: '7.000', gunCount: 1, protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM' as const, simNumber: '', carrier: 'OTHER' as const, host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING' as const, unpluggedStartPolicy: 'V16_WAIT_60_SECONDS' as const, billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES' as const, defaultScenarioId: 'normal' })
    await repository.create(config('10000000000001')); await repository.create(config('10000000000002'))
    const composition = new DesktopRuntimeComposition({ dataRoot: root })
    let first: PileRuntime | undefined
    let firstStop: ReturnType<typeof vi.spyOn> | undefined
    try {
      await composition.batchStart({ pileIds: ['10000000000001', '10000000000002'] })
      const internals = composition as unknown as CompositionInternals
      first = internals.runtimes.get('10000000000001')!
      const second = internals.runtimes.get('10000000000002')!
      firstStop = vi.spyOn(first, 'stop').mockRejectedValueOnce(new Error('first stop failed'))
      const secondStop = vi.spyOn(second, 'stop')

      await expect(composition.batchStop({ pileIds: ['10000000000001', '10000000000002'] })).rejects.toThrow('first stop failed')

      expect(secondStop).toHaveBeenCalledOnce()
      expect(internals.runtimes.has('10000000000001')).toBe(false)
      expect(internals.runtimes.has('10000000000002')).toBe(false)
      expect(internals.runners.has('10000000000001')).toBe(false)
      expect(internals.runners.has('10000000000002')).toBe(false)
    } finally {
      firstStop?.mockRestore()
      await first?.stop().catch(() => undefined)
      await composition.close(); await platform.close()
    }
  })
})

async function closeInOrder(operations: readonly (() => Promise<void>)[]): Promise<void> {
  const failures: unknown[] = []
  for (const operation of operations) {
    const [result] = await Promise.allSettled([Promise.resolve().then(operation)])
    if (result.status === 'rejected') failures.push(result.reason)
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, 'Desktop integration cleanup failed')
}
