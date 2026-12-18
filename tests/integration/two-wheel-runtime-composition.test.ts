import { createServer, type Server, type Socket } from 'node:net'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { ConfigurationRepository } from '../../src/main/persistence/configuration-repository'
import { SessionLog } from '../../src/main/persistence/session-log'
import { registerIpcHandlers } from '../../src/main/ipc/register-handlers'
import { TwoWheelRuntime } from '../../src/main/runtime/two-wheel-runtime'
import { createAppService } from '../../src/main/services/app-service'
import { DesktopRuntimeComposition, type DesktopRuntimeCompositionOptions } from '../../src/main/services/desktop-runtime-composition'
import { createPreloadApi } from '../../src/preload/api'
import {
  TwoWheelCommand,
  twoWheelAllPortStatusRequestCodec,
  twoWheelLoginCodec,
  twoWheelLoginResponseCodec,
  twoWheelHeartbeatCodec,
  twoWheelHeartbeatResponseCodec,
  twoWheelLocalStartCodec,
  twoWheelLocalStartResponseCodec,
  twoWheelRemoteStartCodec,
  twoWheelRemoteStartResponseCodec,
  twoWheelRemoteStopCodec,
  twoWheelRemoteStopResponseCodec,
  twoWheelSettlementCodec,
  twoWheelSettlementResponseCodec,
  twoWheelStageReportCodec,
} from '../../src/core/protocol/two-wheel-messages'
import { encodeTwoWheelFrame, type DecodedTwoWheelFrame } from '../../src/core/protocol/two-wheel-frame'
import { TwoWheelStreamDecoder } from '../../src/core/protocol/two-wheel-stream-decoder'

class FakeTwoWheelPlatform {
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  readonly frames: DecodedTwoWheelFrame[] = []

  constructor() {
    this.server = createServer((socket) => {
      this.sockets.add(socket)
      const decoder = new TwoWheelStreamDecoder()
      socket.on('error', () => undefined)
      socket.on('close', () => this.sockets.delete(socket))
      socket.on('data', (chunk) => {
        for (const result of decoder.push(chunk)) {
          if (!result.ok) continue
          this.frames.push(result.frame)
          switch (result.frame.command) {
            case TwoWheelCommand.LOGIN_REQUEST:
              twoWheelLoginCodec.decode(result.frame.data)
              socket.write(encodeTwoWheelFrame({
                command: TwoWheelCommand.LOGIN_RESPONSE,
                sessionId: result.frame.sessionId,
                data: twoWheelLoginResponseCodec.encode({ result: 0, time: '260917160000' }),
              }))
              break
            case TwoWheelCommand.HEARTBEAT:
              twoWheelHeartbeatCodec.decode(result.frame.data)
              socket.write(encodeTwoWheelFrame({
                command: TwoWheelCommand.HEARTBEAT_RESPONSE,
                sessionId: result.frame.sessionId,
                data: twoWheelHeartbeatResponseCodec.encode({ result: 1 }),
              }))
              break
            case TwoWheelCommand.LOCAL_START: {
              const request = twoWheelLocalStartCodec.decode(result.frame.data)
              socket.write(encodeTwoWheelFrame({
                command: TwoWheelCommand.LOCAL_START_RESPONSE,
                sessionId: result.frame.sessionId,
                data: twoWheelLocalStartResponseCodec.encode({ result: 0, portNo: request.portNo }),
              }))
              break
            }
            case TwoWheelCommand.SETTLEMENT: {
              const request = twoWheelSettlementCodec.decode(result.frame.data)
              socket.write(encodeTwoWheelFrame({
                command: TwoWheelCommand.SETTLEMENT_RESPONSE,
                sessionId: result.frame.sessionId,
                data: twoWheelSettlementResponseCodec.encode({ result: 0, portNo: request.portNo }),
              }))
              break
            }
            default:
              break
          }
        }
      })
    })
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('No TCP address')
    return address.port
  }

  send(command: number, data: Buffer, sessionId: Buffer): void {
    const [socket] = this.sockets
    if (!socket) throw new Error('No connected two-wheel runtime')
    socket.write(encodeTwoWheelFrame({ command, sessionId, data }))
  }

  async waitForCommand(command: number, timeoutMs = 1_000): Promise<DecodedTwoWheelFrame> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const frame = this.frames.find((candidate) => candidate.command === command)
      if (frame) return frame
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error(`Timed out waiting for two-wheel command 0x${command.toString(16)}`)
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()
    if (!this.server.listening) return
    await new Promise<void>((resolve, reject) => this.server.close((error) => error ? reject(error) : resolve()))
  }
}

async function createFixture(portCount: number, publish?: DesktopRuntimeCompositionOptions['publish']) {
  const root = await mkdtemp(path.join(tmpdir(), 'ykc-two-wheel-composition-'))
  const platform = new FakeTwoWheelPlatform()
  const port = await platform.listen()
  const repository = new ConfigurationRepository({ dataRoot: root })
  const pileCode = '1000000000000001'
  await repository.create({
    pileCode,
    pileType: 'AC',
    protocolFamily: 'TWO_WHEEL',
    portCount,
    protocolVersion: 58,
    networkType: 'SIM',
    simNumber: '13800138000000000000',
    carrier: 'OTHER',
    host: '127.0.0.1',
    port,
    loginTimeout: 10,
    heartbeatInterval: 10,
    reconnectDelays: [1, 2, 5],
    moduleId: '6543210987654321',
    hardwareVersion: 'SH10HA01',
    softwareId: 'SIM10000',
    softwareVersion: 100,
    signal: 31,
  })
  const sessionLog = await SessionLog.open({ dataRoot: root })
  const composition = new DesktopRuntimeComposition({ dataRoot: root, sessionLog, publish })
  return { root, platform, pileCode, sessionLog, composition }
}

describe('two-wheel desktop runtime composition', () => {
  it('creates an independent two-wheel runtime and drives local charging over TCP', async () => {
    const { platform, pileCode, sessionLog, composition } = await createFixture(2)
    try {
      await composition.batchStart({ pileIds: [pileCode] })
      const loginFrame = await platform.waitForCommand(TwoWheelCommand.LOGIN_REQUEST)
      expect(twoWheelLoginCodec.decode(loginFrame.data)).toMatchObject({
        mainboardId: pileCode,
        moduleId: '6543210987654321',
        simNumber: '13800138000000000000',
      })
      await platform.waitForCommand(TwoWheelCommand.ALL_PORT_STATUS)
      await vi.waitFor(async () => {
        const frames = await sessionLog.readLines('frames')
        expect(frames).toEqual(expect.arrayContaining([expect.objectContaining({ protocolFamily: 'TWO_WHEEL', protocolVersion: 58 })]))
      })

      const runtime = (composition as unknown as { runtimes: Map<string, unknown> }).runtimes.get(pileCode)
      expect(runtime).toBeInstanceOf(TwoWheelRuntime)
      expect(await composition.snapshot()).toMatchObject({
        piles: [expect.objectContaining({
          protocolFamily: 'TWO_WHEEL', status: 'RUNNING', connected: true, loggedIn: true,
          guns: [
            expect.objectContaining({ portNo: 1, status: 0, phase: 'idle' }),
            expect.objectContaining({ portNo: 2, status: 0, phase: 'idle' }),
          ],
        })],
      })

      await expect(composition.scenarioApply({ pileId: pileCode, gunId: '01', pileType: 'AC', scenarioId: 'normal', scope: 'current-gun' })).rejects.toThrow('两轮')
      await expect(composition.commandService.execute({ pileCode, gunCode: '01', command: 'local-start' })).resolves.toMatchObject({ accepted: true })
      const startFrame = await platform.waitForCommand(TwoWheelCommand.LOCAL_START)
      expect(twoWheelLocalStartCodec.decode(startFrame.data)).toMatchObject({ portNo: 1, status: 1 })
      expect(await composition.snapshot()).toMatchObject({ piles: [expect.objectContaining({ guns: expect.arrayContaining([expect.objectContaining({ portNo: 1, phase: 'charging' })]) })] })
      expect(composition.countChargingDevices()).toBe(1)

      await expect(composition.commandService.execute({ pileCode, gunCode: '01', command: 'local-stop' })).resolves.toMatchObject({ accepted: true })
      const settlementFrame = await platform.waitForCommand(TwoWheelCommand.SETTLEMENT)
      expect(twoWheelSettlementCodec.decode(settlementFrame.data)).toMatchObject({ portNo: 1 })
      const deadline = Date.now() + 1_000
      while (Date.now() < deadline) {
        const snapshot = await composition.snapshot() as { piles: Array<{ guns: Array<{ portNo: number; phase: string }> }> }
        if (snapshot.piles[0]?.guns.some((gun) => gun.portNo === 1 && gun.phase === 'idle')) break
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      expect(await composition.snapshot()).toMatchObject({ piles: [expect.objectContaining({ guns: expect.arrayContaining([expect.objectContaining({ portNo: 1, phase: 'idle' })]) })] })
      expect(composition.countChargingDevices()).toBe(0)
    } finally {
      await composition.close()
      await sessionLog.close()
      await platform.close()
    }
  })

  it('publishes per-port response times after replying to a B0 query over TCP', async () => {
    const publish = vi.fn()
    const { platform, pileCode, sessionLog, composition } = await createFixture(2, publish)
    try {
      await composition.batchStart({ pileIds: [pileCode] })
      const sessionId = Buffer.from('010203040506', 'hex')
      platform.send(TwoWheelCommand.ALL_PORT_STATUS_REQUEST, twoWheelAllPortStatusRequestCodec.encode({ flag: 0 }), sessionId)

      await vi.waitFor(() => {
        expect(platform.frames).toContainEqual(expect.objectContaining({ command: TwoWheelCommand.ALL_PORT_STATUS, sessionId }))
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({ piles: [expect.objectContaining({ pileCode, guns: [
          expect.objectContaining({ portNo: 1, reportedAt: expect.any(String) }),
          expect.objectContaining({ portNo: 2, reportedAt: expect.any(String) }),
        ] })] }))
      })
    } finally {
      await composition.close()
      await sessionLog.close()
      await platform.close()
    }
  })

  it('switches only the remotely started port over IPC and reports the correct port through settlement', async () => {
    const { root, platform, pileCode, sessionLog, composition } = await createFixture(3)
    const service = await createAppService({ dataRoot: root, sessionLog, runtimeCommandService: composition.commandService, operationPorts: composition.operationPorts })
    const handlers = new Map<string, (event: unknown, request: unknown) => unknown>()
    const dispose = registerIpcHandlers({ handle: (channel, handler) => handlers.set(channel, handler), removeHandler: (channel) => handlers.delete(channel) }, service)
    const api = createPreloadApi({ invoke: async (channel, request) => handlers.get(channel)?.({}, request) })
    try {
      await composition.batchStart({ pileIds: [pileCode] })
      const startSession = Buffer.from('010203040506', 'hex')
      const stopSession = Buffer.from('0a0b0c0d0e0f', 'hex')
      const orderNo = '2026121016320443'
      platform.send(TwoWheelCommand.REMOTE_START, twoWheelRemoteStartCodec.encode({ portNo: 3, orderNo, chargeType: 0, consumptionType: 2, durationOrEnergy: 60, cardNo: 0, cardBalance: 0 }), startSession)
      const start = await platform.waitForCommand(TwoWheelCommand.REMOTE_START_RESPONSE)
      expect(start.sessionId).toEqual(startSession)
      expect(twoWheelRemoteStartResponseCodec.decode(start.data)).toEqual({ controlType: 0, portNo: 3 })
      expect(await composition.snapshot()).toMatchObject({ piles: [{ guns: [
        { portNo: 1, phase: 'idle' }, { portNo: 2, phase: 'idle' }, { portNo: 3, phase: 'charging' },
      ] }] })

      await expect(api.orderList({ pageSize: 50, keyword: orderNo.slice(-4), gunKeyword: '3' })).resolves.toMatchObject({
        ok: true, value: { items: [{ orderId: orderNo, pileCode, protocolFamily: 'TWO_WHEEL', gunCode: '03', status: 'active', startAt: expect.any(Number), resendDisabledReason: '结算后可补传' }], total: 1 },
      })

      await expect(api.setTwoWheelGear({ pileId: pileCode, gunId: '01', gear: 5 })).resolves.toMatchObject({ ok: true, value: { accepted: false } })
      await expect(api.setTwoWheelGear({ pileId: pileCode, gunId: '03', gear: 5 })).resolves.toMatchObject({ ok: true, value: { accepted: true } })
      const stage = await platform.waitForCommand(TwoWheelCommand.STAGE_REPORT)
      expect(twoWheelStageReportCodec.decode(stage.data)).toMatchObject({ portNo: 3, currentGear: 1, nextGear: 5, stagePower: 5000 })
      expect(await composition.snapshot()).toMatchObject({ piles: [{ activeGearPower: [1000, 2000, 3000, 4000, 5000], guns: [
        { portNo: 1, phase: 'idle', gear: 1, instantaneousPower: 0 },
        { portNo: 2, phase: 'idle', gear: 1, instantaneousPower: 0 },
        { portNo: 3, phase: 'charging', gear: 5, instantaneousPower: 5000, orderNo },
      ] }] })

      platform.send(TwoWheelCommand.REMOTE_STOP, twoWheelRemoteStopCodec.encode({ portNo: 3 }), stopSession)
      const stop = await platform.waitForCommand(TwoWheelCommand.REMOTE_STOP_RESPONSE)
      const settlement = await platform.waitForCommand(TwoWheelCommand.SETTLEMENT)
      expect(stop.sessionId).toEqual(stopSession)
      expect(twoWheelRemoteStopResponseCodec.decode(stop.data)).toEqual({ controlType: 10, portNo: 3 })
      expect(twoWheelSettlementCodec.decode(settlement.data)).toMatchObject({ portNo: 3, orderNo, stopReason: 7, gear: 5, endPower: 5000 })

      const portFrames = [
        [TwoWheelCommand.REMOTE_START, 'IN'], [TwoWheelCommand.REMOTE_START_RESPONSE, 'OUT'],
        [TwoWheelCommand.STAGE_REPORT, 'OUT'],
        [TwoWheelCommand.REMOTE_STOP, 'IN'], [TwoWheelCommand.REMOTE_STOP_RESPONSE, 'OUT'],
        [TwoWheelCommand.SETTLEMENT, 'OUT'], [TwoWheelCommand.SETTLEMENT_RESPONSE, 'IN'],
      ] as const
      await vi.waitFor(async () => {
        expect(await sessionLog.readLines('frames')).toEqual(expect.arrayContaining(portFrames.map(([type, direction]) => (
          expect.objectContaining({ pileId: pileCode, gunId: '03', type, direction })
        ))))
        expect(await composition.snapshot()).toMatchObject({ piles: [{ guns: [
          { portNo: 1, phase: 'idle' }, { portNo: 2, phase: 'idle' }, { portNo: 3, phase: 'idle' },
        ] }] })
        await expect(api.orderList({ pageSize: 50, status: 'confirmed' })).resolves.toMatchObject({
          ok: true, value: { items: [{
            orderId: orderNo, pileCode, gunCode: '03', status: 'confirmed', startAt: expect.any(Number), endAt: expect.any(Number),
            energyKwh: expect.stringMatching(/^\d+\.\d{3}$/), amountYuan: expect.stringMatching(/^\d+\.\d{2}$/), resendDisabledReason: '平台已确认，无需补传',
          }], total: 1 },
        })
      })
    } finally {
      dispose()
      await composition.close()
      await service.close()
      await platform.close()
    }
  })
})
