import { createServer, type Server, type Socket } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { encodeTwoWheelFrame, type DecodedTwoWheelFrame } from '../../../src/core/protocol/two-wheel-frame'
import {
  TwoWheelCommand,
  twoWheelAllPortStatusCodec,
  twoWheelHeartbeatCodec,
  twoWheelHeartbeatResponseCodec,
  twoWheelLoginCodec,
  twoWheelLoginResponseCodec,
  twoWheelTimeRequestCodec,
} from '../../../src/core/protocol/two-wheel-messages'
import { TwoWheelStreamDecoder } from '../../../src/core/protocol/two-wheel-stream-decoder'
import { TwoWheelTcpClient } from '../../../src/main/network/two-wheel-tcp-client'

const pileCode = '1234567890123456'
const moduleId = '6543210987654321'
const simNumber = '13800138000000000000'

class FakeTwoWheelPlatform {
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  readonly frames: DecodedTwoWheelFrame[] = []

  constructor(private readonly handle: (frame: DecodedTwoWheelFrame, socket: Socket) => void) {
    this.server = createServer((socket) => {
      this.sockets.add(socket)
      const decoder = new TwoWheelStreamDecoder()
      socket.on('error', () => undefined)
      socket.on('close', () => this.sockets.delete(socket))
      socket.on('data', (chunk) => {
        for (const result of decoder.push(chunk)) {
          if (!result.ok) continue
          this.frames.push(result.frame)
          this.handle(result.frame, socket)
          this.emit('frame', result.frame)
        }
      })
    })
  }

  private readonly listeners = new Set<(frame: DecodedTwoWheelFrame) => void>()

  onFrame(listener: (frame: DecodedTwoWheelFrame) => void): void { this.listeners.add(listener) }

  private emit(_event: 'frame', frame: DecodedTwoWheelFrame): void {
    for (const listener of this.listeners) listener(frame)
  }

  waitForNextFrame(predicate: (frame: DecodedTwoWheelFrame) => boolean): Promise<DecodedTwoWheelFrame> {
    const existing = this.frames.find(predicate)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve) => {
      const listener = (frame: DecodedTwoWheelFrame): void => {
        if (!predicate(frame)) return
        this.listeners.delete(listener)
        resolve(frame)
      }
      this.listeners.add(listener)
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

  send(socket: Socket, command: number, data: Buffer, sessionId: Buffer): void {
    socket.write(encodeTwoWheelFrame({ command, data, sessionId }))
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()
    if (!this.server.listening) return
    await new Promise<void>((resolve, reject) => this.server.close((error) => error ? reject(error) : resolve()))
  }
}

const clients: TwoWheelTcpClient[] = []
const platforms: FakeTwoWheelPlatform[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(clients.splice(0).map((client) => client.stop()))
  await Promise.all(platforms.splice(0).map((platform) => platform.close()))
})

function client(port: number, overrides: Partial<ConstructorParameters<typeof TwoWheelTcpClient>[0]> = {}): TwoWheelTcpClient {
  const value = new TwoWheelTcpClient({
    host: '127.0.0.1',
    port,
    pileCode,
    moduleId,
    hardwareVersion: 'SH02HA01',
    softwareId: 'SIM10000',
    softwareVersion: 100,
    simNumber,
    signal: 31,
    heartbeatIntervalMs: 60_000,
    reconnectDelaysMs: [10],
    ...overrides,
  })
  clients.push(value)
  return value
}

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${message}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('TwoWheelTcpClient', () => {
  it('uses three-second login retries for the first ten attempts, then five seconds, and stops after A1', async () => {
    vi.useFakeTimers()
    let loginCount = 0
    const platform = new FakeTwoWheelPlatform((frame, socket) => {
      if (frame.command !== TwoWheelCommand.LOGIN_REQUEST) return
      const login = twoWheelLoginCodec.decode(frame.data)
      expect(login.mainboardId).toBe(pileCode)
      loginCount += 1
      if (loginCount === 11) {
        platform.send(socket, TwoWheelCommand.LOGIN_RESPONSE, twoWheelLoginResponseCodec.encode({ result: 0, time: '260917160000' }), frame.sessionId)
      }
    })
    platforms.push(platform)
    const tcp = client(await platform.listen())
    const firstLogin = platform.waitForNextFrame((frame) => frame.command === TwoWheelCommand.LOGIN_REQUEST)
    const started = tcp.start()
    await firstLogin

    for (let attempt = 2; attempt <= 10; attempt += 1) {
      const nextLogin = platform.waitForNextFrame((frame) => frame.command === TwoWheelCommand.LOGIN_REQUEST && platform.frames.filter((candidate) => candidate.command === TwoWheelCommand.LOGIN_REQUEST).indexOf(frame) >= attempt - 1)
      await vi.advanceTimersByTimeAsync(3_000)
      await nextLogin
      expect(loginCount).toBe(attempt)
    }
    expect(loginCount).toBe(10)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(loginCount).toBe(10)

    const eleventh = platform.waitForNextFrame((frame) => frame.command === TwoWheelCommand.LOGIN_REQUEST && loginCount === 11)
    await vi.advanceTimersByTimeAsync(1)
    await eleventh
    await started
    expect(tcp.state).toBe('online')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(loginCount).toBe(11)
  })

  it('does not clear an A5 wait on ordinary traffic and reconnects after three missed heartbeats', async () => {
    const socketIds = new Map<Socket, number>()
    let nextSocketId = 0
    let loginCount = 0
    let heartbeatCount = 0
    let ordinaryFrameCount = 0
    const platform = new FakeTwoWheelPlatform((frame, socket) => {
      if (!socketIds.has(socket)) socketIds.set(socket, ++nextSocketId)
      const socketId = socketIds.get(socket)!
      if (frame.command === TwoWheelCommand.LOGIN_REQUEST) {
        loginCount += 1
        twoWheelLoginCodec.decode(frame.data)
        platform.send(socket, TwoWheelCommand.LOGIN_RESPONSE, twoWheelLoginResponseCodec.encode({ result: 0, time: '260917160000' }), frame.sessionId)
        return
      }
      if (frame.command !== TwoWheelCommand.HEARTBEAT) return
      heartbeatCount += 1
      twoWheelHeartbeatCodec.decode(frame.data)
      if (socketId > 1) {
        platform.send(socket, TwoWheelCommand.HEARTBEAT_RESPONSE, twoWheelHeartbeatResponseCodec.encode({ result: 1 }), frame.sessionId)
        return
      }
      platform.send(socket, TwoWheelCommand.ALL_PORT_STATUS, twoWheelAllPortStatusCodec.encode({
        overallStatus: 0,
        inputVoltage: 220,
        temperature: 25,
        portCount: 1,
        portStates: [0],
        chargingPortCount: 0,
        ports: [],
      }), frame.sessionId)
    })
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 20, reconnectDelaysMs: [10] })
    tcp.on('frame', () => { ordinaryFrameCount += 1 })
    await tcp.start()

    await waitFor(() => heartbeatCount >= 1, 'first heartbeat')
    await waitFor(() => loginCount >= 2, 'heartbeat recovery login')
    expect(ordinaryFrameCount).toBe(1)
    expect(tcp.state).toBe('online')
  })

  it('uploads the local BCD time once per day after login', async () => {
    vi.useFakeTimers()
    const now = new Date(2026, 8, 17, 16, 0, 0, 0).getTime()
    const platform = new FakeTwoWheelPlatform((frame, socket) => {
      if (frame.command !== TwoWheelCommand.LOGIN_REQUEST) return
      platform.send(socket, TwoWheelCommand.LOGIN_RESPONSE, twoWheelLoginResponseCodec.encode({ result: 0, time: '260917160000' }), frame.sessionId)
    })
    platforms.push(platform)
    const tcp = client(await platform.listen(), { now: () => now, heartbeatIntervalMs: 2 * 24 * 60 * 60 * 1_000 })
    await tcp.start()

    const timeRequest = platform.waitForNextFrame((frame) => frame.command === TwoWheelCommand.TIME_REQUEST)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000)
    expect(twoWheelTimeRequestCodec.decode((await timeRequest).data)).toEqual({ time: '260917160000' })
  })
})
