import { getEventListeners } from 'node:events'
import type { Socket } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createGunCode,
  createPileCode,
  heartbeatRequestCodec,
  heartbeatResponseCodec,
} from '../../src/core/protocol/messages'
import { decodeFrame } from '../../src/core/protocol/frame'
import { FrameStreamDecoder } from '../../src/core/protocol/stream-decoder'
import { ActiveSequence, TcpClient, type TcpProtocolFrameEvent } from '../../src/main/network/tcp-client'
import { FakePlatform } from './fake-platform'

const pileCode = createPileCode('10000000000001')
const gunCodes = [createGunCode('01'), createGunCode('02')]
const platforms: FakePlatform[] = []
const clients: TcpClient[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(clients.splice(0).map((client) => client.stop()))
  await Promise.all(platforms.splice(0).map((platform) => platform.close()))
})

function client(port: number, overrides: Partial<ConstructorParameters<typeof TcpClient>[0]> = {}): TcpClient {
  const value = new TcpClient({
    host: '127.0.0.1',
    port,
    pileCode,
    pileType: 'AC',
    gunCodes,
    heartbeatIntervalMs: 25,
    loginTimeoutMs: 200,
    reconnectDelaysMs: [10, 20],
    ...overrides,
  })
  clients.push(value)
  return value
}

async function waitFor(
  predicate: () => boolean,
  message: string,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${message}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function clientSocket(tcp: TcpClient): Socket {
  const socket = (tcp as unknown as { socket?: Socket }).socket
  if (!socket) throw new Error('TCP client has no socket')
  return socket
}

describe('TCP login and heartbeat supervision', () => {
  it('defaults heartbeat scheduling to the configured ten-second standard', async () => {
    vi.useFakeTimers()
    const tcp = new TcpClient({
      host: '127.0.0.1', port: 1, pileCode, pileType: 'AC', gunCodes,
    })

    expect(tcp.heartbeatPeriodMs).toBe(10_000)
    await tcp.stop()
  })

  it('emits immutable protocol frame events for login, heartbeat, business, and malformed traffic', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    const events: TcpProtocolFrameEvent[] = []
    tcp.on('protocolFrame', (event: TcpProtocolFrameEvent) => events.push(event))

    await tcp.start()
    await platform.waitForFrames(3)
    const login = platform.frames[0]!
    platform.send(login.socket, 88, 0x12, Buffer.concat([Buffer.from(pileCode, 'hex'), Buffer.from(gunCodes[0], 'hex')]))
    const bad = Buffer.from([0x68, 0x04, 0x01, 0x00, 0x00, 0x12, 0x00, 0x00])
    platform.sendRaw(login.socket, bad)
    await waitFor(() => events.some(({ crc }) => crc === 'invalid'), 'bad frame event')

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ direction: 'tx', type: 0x01, sequence: 0, crc: 'valid', pileCode }),
      expect.objectContaining({ direction: 'rx', type: 0x02, sequence: 0, crc: 'valid', pileCode }),
      expect.objectContaining({ direction: 'tx', type: 0x03, crc: 'valid', pileCode, gunCode: gunCodes[0] }),
      expect.objectContaining({ direction: 'rx', type: 0x04, crc: 'valid', pileCode, gunCode: gunCodes[0] }),
      expect.objectContaining({ direction: 'rx', type: 0x12, sequence: 88, crc: 'valid', pileCode, gunCode: gunCodes[0] }),
      expect.objectContaining({ direction: 'rx', crc: 'invalid', error: 'CRC_MISMATCH' }),
    ]))
    const firstRaw = events[0]!.rawHex
    login.body.fill(0xff)
    expect(events[0]!.rawHex).toBe(firstRaw)
  })

  it('contains throwing protocol and state observers without interrupting login', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    const observerErrors: Array<{ event: string; error: unknown }> = []
    tcp.on('observerError', (entry) => observerErrors.push(entry as { event: string; error: unknown }))
    tcp.on('observerError', async () => { throw new Error('observer error observer failed') })
    tcp.on('protocolFrame', () => { throw new Error('frame observer failed') })
    tcp.on('protocolFrame', async () => { throw new Error('async frame observer failed') })
    tcp.on('state', () => { throw new Error('state observer failed') })

    await tcp.start()
    await platform.waitForFrames(3)
    expect(tcp.state).toBe('online')
    expect(observerErrors.some(({ event }) => event === 'protocolFrame')).toBe(true)
    expect(observerErrors.some(({ event }) => event === 'state')).toBe(true)
    await waitFor(() => observerErrors.filter(({ event }) => event === 'protocolFrame').length >= 2, 'async observer error')
  })

  it('wraps the pile active sequence and resets it for a new connection', () => {
    const sequence = new ActiveSequence()
    expect(sequence.take()).toBe(0)
    sequence.reset(0xffff)
    expect([sequence.take(), sequence.take()]).toEqual([0xffff, 0])
    sequence.reset()
    expect(sequence.take()).toBe(0)
  })

  it('logs in with sequence zero and shares the active sequence across guns', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const port = await platform.listen()
    const tcp = client(port)

    await tcp.start()
    await platform.waitForFrames(3)

    expect(tcp.state).toBe('online')
    expect(platform.frames.slice(0, 3).map(({ type, sequence }) => [type, sequence])).toEqual([
      [0x01, 0],
      [0x03, 1],
      [0x03, 2],
    ])
    expect(platform.frames.slice(1, 3).map((frame) => heartbeatRequestCodec.decode(frame.body))).toEqual([
      { pileCode, gunCode: gunCodes[0], gunStatus: 0 },
      { pileCode, gunCode: gunCodes[1], gunStatus: 0 },
    ])
  })

  it('applies wire faults after encoding and rejects an unwritten merge on stop', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    const events: TcpProtocolFrameEvent[] = []
    tcp.on('protocolFrame', (event: TcpProtocolFrameEvent) => events.push(event))
    await tcp.start()
    await platform.waitForFrames(3)
    platform.rawChunks.length = 0
    await tcp.writeActive(0x13, Buffer.alloc(0), undefined, { type: 'CRC_CORRUPTION' }, {
      pileId: pileCode, gunId: gunCodes[0], type: 0x13, role: 'ACTIVE',
    })
    await waitFor(() => platform.rawChunks.length > 0, 'corrupted wire')
    expect(() => decodeFrame(platform.rawChunks.at(-1)!)).toThrow(/CRC/i)
    expect(events).toContainEqual(expect.objectContaining({ direction: 'tx', crc: 'invalid', error: 'TRANSPORT_FAULT' }))

    const secondGunContext = {
      pileId: pileCode, gunId: gunCodes[1], type: 0x31, role: 'ACTIVE' as const,
    }
    const sensitiveBody = Buffer.alloc(64, 0x32)
    const sensitiveSequence = await tcp.writeActive(
      0x31, sensitiveBody, undefined, { type: 'CRC_CORRUPTION' }, secondGunContext,
    )
    await waitFor(
      () => events.some(({ sequence }) => sequence === sensitiveSequence),
      'corrupted second-gun frame event',
    )
    expect(events).toContainEqual(expect.objectContaining({
      direction: 'tx', crc: 'invalid', error: 'TRANSPORT_FAULT',
      pileCode, gunCode: gunCodes[1], type: 0x31, sequence: sensitiveSequence,
    }))

    const beforeBatch = platform.frames.length
    platform.rawChunks.length = 0
    const batchSequences = await tcp.writeActiveBatch([
      { type: 0x13, body: Buffer.alloc(0), context: {
        pileId: pileCode, gunId: gunCodes[0], type: 0x13, role: 'ACTIVE',
      } },
      { type: 0x23, body: Buffer.from([1]), context: {
        pileId: pileCode, gunId: gunCodes[0], type: 0x23, role: 'ACTIVE',
      } },
    ], undefined, { type: 'MERGE_FRAME' })
    await platform.waitForFrames(beforeBatch + 2)
    expect(batchSequences[1]).toBe((batchSequences[0] + 1) & 0xffff)
    expect(platform.rawChunks).toHaveLength(1)
    const batchResults = new FrameStreamDecoder().push(platform.rawChunks[0])
    expect(batchResults.filter(({ ok }) => ok).map((result) => result.ok && result.frame.type)).toEqual([0x13, 0x23])
    expect(events).toEqual(expect.arrayContaining(batchSequences.map((sequence, index) => expect.objectContaining({
      direction: 'tx', crc: 'valid', sequence, type: index === 0 ? 0x13 : 0x23,
      pileCode, gunCode: gunCodes[0],
    }))))
    await tcp.stop()
  })

  it('shares one startup flight and can start again after stop without listener leaks', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    const first = tcp.start()
    const duplicate = tcp.start()
    expect(duplicate).toBe(first)
    await Promise.all([first, duplicate])
    const firstSocket = clientSocket(tcp)
    expect(firstSocket.listenerCount('data')).toBe(1)
    await tcp.stop()
    expect(firstSocket.listenerCount('data')).toBe(0)
    await tcp.start()
    await waitFor(() => platform.frames.filter(({ type }) => type === 0x01).length === 2, 'second login')
    expect(clientSocket(tcp).listenerCount('data')).toBe(1)
  })

  it('shares the startup flight while post-login recovery is still running', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    let releaseRecovery!: () => void
    const recovery = new Promise<void>((resolve) => { releaseRecovery = resolve })
    tcp.setPostLoginRecovery(() => recovery)
    const first = tcp.start()
    await waitFor(() => tcp.state === 'online', 'authenticated recovery state')
    const duplicate = tcp.start()
    expect(duplicate).toBe(first)
    releaseRecovery()
    await Promise.all([first, duplicate])
  })

  it.each(['resolve', 'reject'] as const)('ignores a stale %s from an earlier connection recovery', async (outcome) => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500, reconnectDelaysMs: [5] })
    let recoveryCalls = 0
    let settleStale!: () => void
    let staleSignal: AbortSignal | undefined
    tcp.setPostLoginRecovery(async (signal) => {
      recoveryCalls += 1
      if (recoveryCalls !== 2) return
      staleSignal = signal
      await new Promise<void>((resolve, reject) => {
        settleStale = () => outcome === 'resolve' ? resolve() : reject(new Error('stale recovery failed'))
      })
    })
    await tcp.start()
    platform.drop(platform.frames.find(({ type }) => type === 0x01)!.socket)
    await waitFor(() => recoveryCalls === 2, 'second connection recovery')
    const secondLogin = platform.frames.filter(({ type }) => type === 0x01).at(-1)!
    platform.drop(secondLogin.socket)
    await waitFor(() => recoveryCalls === 3, 'third connection recovery')
    expect(staleSignal?.aborted).toBe(true)
    settleStale()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(tcp.state).toBe('online')
    expect(platform.frames.filter(({ type }) => type === 0x01)).toHaveLength(3)
    expect(platform.frames.filter(({ type, socket }) => type === 0x03 && socket === secondLogin.socket)).toHaveLength(0)
  })

  it('does not start recovery when an online state observer synchronously stops the connection', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    let recoveries = 0
    tcp.setPostLoginRecovery(async () => { recoveries += 1 })
    tcp.on('state', (state) => { if (state === 'online') void tcp.stop() })
    const started = tcp.start()
    await expect(started).rejects.toThrow('stopped')
    expect(recoveries).toBe(0)
    expect(tcp.state).toBe('disconnected')
  })

  it('rejects login refusal and timeout without leaving resources online', async () => {
    const refused = new FakePlatform()
    refused.loginResult = 1
    platforms.push(refused)
    const refusedClient = client(await refused.listen(), { reconnectDelaysMs: [] })
    await expect(refusedClient.start()).rejects.toThrow(/login rejected/i)
    expect(refusedClient.state).toBe('disconnected')

    const silent = new FakePlatform()
    silent.autoLogin = false
    platforms.push(silent)
    const silentClient = client(await silent.listen(), {
      loginTimeoutMs: 20,
      reconnectDelaysMs: [],
    })
    await expect(silentClient.start()).rejects.toThrow(/login timeout/i)
    expect(silentClient.state).toBe('disconnected')
  })

  it('can start again without stop after terminal login rejection and timeout', async () => {
    const refused = new FakePlatform()
    refused.loginResult = 1
    platforms.push(refused)
    const refusedClient = client(await refused.listen(), { reconnectDelaysMs: [] })
    const rejected = refusedClient.start()
    await expect(rejected).rejects.toThrow(/login rejected/i)
    refused.loginResult = 0
    await refusedClient.start()
    expect(refusedClient.state).toBe('online')

    const silent = new FakePlatform()
    silent.autoLogin = false
    platforms.push(silent)
    const timed = client(await silent.listen(), { loginTimeoutMs: 20, reconnectDelaysMs: [] })
    const timeout = timed.start()
    await expect(timeout).rejects.toThrow(/login timeout/i)
    silent.autoLogin = true
    await timed.start()
    expect(timed.state).toBe('online')
  })

  it('can start again after terminal post-login recovery failure', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { reconnectDelaysMs: [] })
    let fail = true
    tcp.setPostLoginRecovery(async () => {
      if (fail) throw new Error('recovery failed')
    })
    const first = tcp.start()
    await expect(first).rejects.toThrow('recovery failed')
    fail = false
    await tcp.start()
    expect(tcp.state).toBe('online')
  })

  it('does not clear an outstanding heartbeat for wrong identity or sequence', async () => {
    const platform = new FakePlatform()
    platform.autoHeartbeat = false
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 200 })
    await tcp.start()
    await platform.waitForFrames(3)
    const heartbeat = platform.frames.find((frame) => frame.type === 0x03)!

    platform.send(heartbeat.socket, heartbeat.sequence + 1, 0x04, heartbeat.body.subarray(0, 9))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(tcp.outstandingHeartbeatCount).toBe(2)
  })

  it('clears only the matching gun heartbeat after invalid pile, gun, and sequence replies', async () => {
    const platform = new FakePlatform()
    platform.autoHeartbeat = false
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    await tcp.start()
    await platform.waitForFrames(3)
    const first = platform.frames.find((frame) => frame.type === 0x03 && frame.body[7] === 0x01)!
    const second = platform.frames.find((frame) => frame.type === 0x03 && frame.body[7] === 0x02)!

    platform.send(first.socket, first.sequence, 0x04, heartbeatResponseCodec.encode({
      pileCode: createPileCode('10000000000099'),
      gunCode: gunCodes[0],
      response: 0,
    }))
    platform.send(first.socket, first.sequence, 0x04, heartbeatResponseCodec.encode({
      pileCode,
      gunCode: gunCodes[1],
      response: 0,
    }))
    platform.send(first.socket, first.sequence + 1, 0x04, heartbeatResponseCodec.encode({
      pileCode,
      gunCode: gunCodes[0],
      response: 0,
    }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(tcp.outstandingHeartbeatCount).toBe(2)

    platform.send(first.socket, first.sequence, 0x04, heartbeatResponseCodec.encode({
      pileCode,
      gunCode: gunCodes[0],
      response: 0,
    }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(tcp.outstandingHeartbeatCount).toBe(1)

    platform.send(second.socket, second.sequence, 0x04, heartbeatResponseCodec.encode({
      pileCode,
      gunCode: gunCodes[1],
      response: 0,
    }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(tcp.outstandingHeartbeatCount).toBe(0)
  })

  it('reuses a passive request sequence without consuming the active counter', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    await tcp.start()
    await platform.waitForFrames(3)

    await tcp.writeResponse(777, 0x04, Buffer.alloc(9))
    await tcp.writeActive(0x09, Buffer.from(pileCode, 'hex'))
    await platform.waitForFrames(5)

    expect(platform.frames.slice(-2).map(({ sequence }) => sequence)).toEqual([777, 3])
  })

  it('reconnects after three missed responses and restarts login at sequence zero', async () => {
    const platform = new FakePlatform()
    platform.autoHeartbeat = false
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      heartbeatIntervalMs: 10,
      reconnectDelaysMs: [5],
    })
    await tcp.start()
    await platform.waitForFrames(8)
    const logins = platform.frames.filter((frame) => frame.type === 0x01)
    expect(logins).toHaveLength(2)
    expect(logins.map((frame) => frame.sequence)).toEqual([0, 0])
  })

  it('keeps startup pending and schedules recovery when login times out', async () => {
    const platform = new FakePlatform()
    platform.autoLogin = false
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      loginTimeoutMs: 20,
      reconnectDelaysMs: [10],
      heartbeatIntervalMs: 500,
    })
    const delays: number[] = []
    tcp.on('reconnectScheduled', (delay: number) => delays.push(delay))
    const startup = tcp.start().then(() => true, () => false)
    await platform.waitForFrames(1)
    await new Promise((resolve) => setTimeout(resolve, 25))

    expect(delays).toEqual([10])
    platform.autoLogin = true
    await expect(startup).resolves.toBe(true)
    expect(platform.frames.filter((frame) => frame.type === 0x01).map((frame) => frame.sequence)).toEqual([0, 0])
  })

  it('applies configured reconnect backoff to an initial connect error', async () => {
    const unavailable = new FakePlatform()
    const port = await unavailable.listen()
    await unavailable.close()
    const delays: number[] = []
    const tcp = client(port, {
      reconnectDelaysMs: [17, 29],
      reconnectScheduler: {
        set: (_callback, delay) => { delays.push(delay); return Symbol('retry') },
        clear: () => undefined,
      },
    })
    const startup = tcp.start()
    await waitFor(() => tcp.state === 'recovering', 'initial reconnect schedule')
    expect(delays).toEqual([17])
    await tcp.stop()
    await expect(startup).rejects.toThrow('stopped')
  })

  it('keeps recovery context across rejected and timed-out reconnect logins', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      loginTimeoutMs: 20,
      reconnectDelaysMs: [5, 10, 30],
      heartbeatIntervalMs: 500,
    })
    const delays: number[] = []
    tcp.on('reconnectScheduled', (delay: number) => delays.push(delay))
    await tcp.start()

    platform.loginResult = 1
    platform.drop(platform.frames[0].socket)
    await waitFor(() => platform.frames.filter((frame) => frame.type === 0x01).length >= 2, 'rejected recovery login')
    await waitFor(() => delays.length >= 2, 'reconnect after login rejection')

    platform.autoLogin = false
    await waitFor(() => platform.frames.filter((frame) => frame.type === 0x01).length >= 3, 'silent recovery login')
    await waitFor(() => delays.length >= 3, 'reconnect after login timeout')

    expect(delays.slice(0, 3)).toEqual([5, 10, 30])
    expect(tcp.state).toBe('recovering')
  })

  it('uses the complete default reconnect cadence through a controllable scheduler', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const scheduled: Array<{ callback: () => void; delay: number; cancelled: boolean }> = []
    const tcp = client(await platform.listen(), {
      heartbeatIntervalMs: 60_000,
      reconnectDelaysMs: undefined,
      reconnectScheduler: {
        set: (callback, delay) => {
          const task = { callback, delay, cancelled: false }
          scheduled.push(task)
          return task
        },
        clear: (handle) => void ((handle as { cancelled: boolean }).cancelled = true),
      },
    })
    await tcp.start()
    platform.loginResult = 1
    platform.drop(platform.frames[0]!.socket)

    for (let index = 0; index < 5; index += 1) {
      await waitFor(() => scheduled.length > index, `reconnect schedule ${index + 1}`)
      const task = scheduled[index]!
      task.callback()
      await waitFor(() => platform.frames.filter(({ type }) => type === 0x01).length >= index + 2, `reconnect login ${index + 1}`)
    }
    expect(scheduled.slice(0, 5).map(({ delay }) => delay)).toEqual([1_000, 2_000, 5_000, 10_000, 30_000])
  })

  it('resets reconnect backoff after every successful login', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      reconnectDelaysMs: [5, 20],
      heartbeatIntervalMs: 500,
    })
    const delays: number[] = []
    tcp.on('reconnectScheduled', (delay: number) => delays.push(delay))
    await tcp.start()

    platform.drop(platform.frames[0].socket)
    await waitFor(() => platform.frames.filter((frame) => frame.type === 0x01).length >= 2, 'first relogin')
    await waitFor(() => tcp.state === 'online', 'first recovery online')
    const latestLogin = platform.frames.filter((frame) => frame.type === 0x01).at(-1)!
    platform.drop(latestLogin.socket)
    await waitFor(() => platform.frames.filter((frame) => frame.type === 0x01).length >= 3, 'second relogin')

    expect(delays).toEqual([5, 5])
  })

  it('keeps heartbeat supervision isolated between clients', async () => {
    const silent = new FakePlatform()
    silent.autoHeartbeat = false
    const healthy = new FakePlatform()
    platforms.push(silent, healthy)
    const recovering = client(await silent.listen(), {
      heartbeatIntervalMs: 10,
      reconnectDelaysMs: [50],
    })
    const online = client(await healthy.listen(), { heartbeatIntervalMs: 10 })
    await Promise.all([recovering.start(), online.start()])
    await waitFor(() => recovering.state === 'recovering', 'silent client recovery')

    expect(online.state).toBe('online')
    expect(online.outstandingHeartbeatCount).toBeLessThanOrEqual(gunCodes.length)
  })

  it('aborts pending writes from either the caller or the client lifecycle without leaking listeners', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), { heartbeatIntervalMs: 500 })
    await tcp.start()
    const socket = clientSocket(tcp)
    const callbacks: Array<(error?: Error | null) => void> = []
    const write = vi.spyOn(socket, 'write').mockImplementation(((_wire: Uint8Array, callback: (error?: Error | null) => void) => {
      callbacks.push(callback)
      return true
    }) as typeof socket.write)

    const caller = new AbortController()
    const callerWrite = tcp.writeActive(0x09, Buffer.from(pileCode, 'hex'), caller.signal)
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(1)
    caller.abort()
    await expect(callerWrite).rejects.toThrow(/aborted/i)
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0)

    const lifecycleWrite = tcp.writeActive(0x09, Buffer.from(pileCode, 'hex'))
    const stopping = tcp.stop()
    await expect(lifecycleWrite).rejects.toThrow(/aborted/i)
    callbacks.forEach((callback) => callback(null))
    await stopping
    write.mockRestore()
  })

  it('aborts a pending write and removes its caller listener when the connection drops', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      heartbeatIntervalMs: 500,
      reconnectDelaysMs: [100],
    })
    await tcp.start()
    const socket = clientSocket(tcp)
    const callbacks: Array<(error?: Error | null) => void> = []
    const write = vi.spyOn(socket, 'write').mockImplementation(((_wire: Uint8Array, callback: (error?: Error | null) => void) => {
      callbacks.push(callback)
      return true
    }) as typeof socket.write)
    const caller = new AbortController()

    const pending = tcp.writeActive(0x09, Buffer.from(pileCode, 'hex'), caller.signal)
    socket.emit('end')

    await expect(pending).rejects.toThrow(/aborted/i)
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0)
    callbacks.forEach((callback) => callback(null))
    write.mockRestore()
  })

  it('removes named socket listeners and schedules one reconnect for overlapping terminal events', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      heartbeatIntervalMs: 500,
      reconnectDelaysMs: [100],
    })
    const delays: number[] = []
    tcp.on('reconnectScheduled', (delay: number) => delays.push(delay))
    await tcp.start()
    const socket = clientSocket(tcp)

    socket.emit('error', new Error('forced failure'))
    socket.emit('end')
    socket.destroy()
    await waitFor(() => delays.length > 0, 'one reconnect schedule')

    expect(delays).toEqual([100])
    expect(['connect', 'data', 'error', 'close'].map((event) => socket.listenerCount(event))).toEqual([0, 0, 0, 0])
    expect(socket.rawListeners('end').map((listener) => listener.name)).not.toContain('end')
  })

  it('cancels login and reconnect timers when stopped', async () => {
    const platform = new FakePlatform()
    platform.autoLogin = false
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      loginTimeoutMs: 20,
      reconnectDelaysMs: [20],
    })
    const delays: number[] = []
    tcp.on('reconnectScheduled', (delay: number) => delays.push(delay))
    const startup = tcp.start()
    await platform.waitForFrames(1)
    await tcp.stop()
    await expect(startup).rejects.toThrow(/stopped/i)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(delays).toEqual([])
    expect(tcp.state).toBe('disconnected')
  })

  it('reconnects exactly once after a malformed platform stream', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    const tcp = client(await platform.listen(), {
      heartbeatIntervalMs: 500,
      reconnectDelaysMs: [5],
    })
    const delays: number[] = []
    tcp.on('reconnectScheduled', (delay: number) => delays.push(delay))
    await tcp.start()
    const login = platform.frames[0]

    platform.sendRaw(login.socket, Buffer.from([0x67, 0x01, 0x02]))
    await waitFor(() => platform.frames.filter((frame) => frame.type === 0x01).length >= 2, 'login after malformed stream')

    expect(delays).toEqual([5])
  })

  it('settles pending frame waits immediately when the fake platform closes', async () => {
    const platform = new FakePlatform()
    platforms.push(platform)
    await platform.listen()
    const pending = platform.waitForFrames(1, 200)
    const assertion = expect(pending).rejects.toThrow(/closed/i)

    await platform.close()

    await assertion
  })
})
