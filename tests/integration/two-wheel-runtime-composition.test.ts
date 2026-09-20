import { createServer, type Server, type Socket } from 'node:net'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { ConfigurationRepository } from '../../src/main/persistence/configuration-repository'
import { SessionLog } from '../../src/main/persistence/session-log'
import { TwoWheelRuntime } from '../../src/main/runtime/two-wheel-runtime'
import { DesktopRuntimeComposition } from '../../src/main/services/desktop-runtime-composition'
import {
  TwoWheelCommand,
  twoWheelLoginCodec,
  twoWheelLoginResponseCodec,
  twoWheelHeartbeatCodec,
  twoWheelHeartbeatResponseCodec,
  twoWheelLocalStartCodec,
  twoWheelLocalStartResponseCodec,
  twoWheelSettlementCodec,
  twoWheelSettlementResponseCodec,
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

describe('two-wheel desktop runtime composition', () => {
  it('creates an independent two-wheel runtime and drives local charging over TCP', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-two-wheel-composition-'))
    const platform = new FakeTwoWheelPlatform()
    const port = await platform.listen()
    const repository = new ConfigurationRepository({ dataRoot: root })
    const pileCode = '1000000000000001'
    await repository.create({
      pileCode,
      pileType: 'AC',
      protocolFamily: 'TWO_WHEEL',
      portCount: 2,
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
    const composition = new DesktopRuntimeComposition({ dataRoot: root, sessionLog })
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
    } finally {
      await composition.close()
      await sessionLog.close()
      await platform.close()
    }
  })
})
