import { afterEach, describe, expect, it, vi } from 'vitest'

import { createGunCode, createPileCode } from '../../src/core/protocol/messages'
import { TcpClient } from '../../src/main/network/tcp-client'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'
import { RuntimeCapacityError, RuntimeManager } from '../../src/main/runtime/runtime-manager'
import { FakePlatform } from './fake-platform'

afterEach(() => {
  vi.useRealTimers()
})

const billingModel = {
  modelCode: '0001' as never,
  sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
  peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
  flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
  valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
  lossPercent: 0 as never, periods: Array(48).fill(0) as never,
}

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${message}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('multiple pile manager', () => {
  it('limits started piles to ten and releases capacity on stop', async () => {
    const starts: string[] = []
    const stops: string[] = []
    const manager = new RuntimeManager({
      create: (id) => ({
        start: async () => void starts.push(id),
        stop: async () => void stops.push(id),
      }),
    })
    for (let index = 0; index < 10; index += 1) await manager.start(`pile-${index}`)
    await expect(manager.start('pile-10')).rejects.toBeInstanceOf(RuntimeCapacityError)
    await manager.stop('pile-0')
    await manager.start('pile-10')
    expect(starts).toHaveLength(11)
    expect(stops).toEqual(['pile-0'])
    await manager.stopAll()
  })

  it('deduplicates concurrent starts for the same pile', async () => {
    let count = 0
    const manager = new RuntimeManager({
      create: () => ({ start: async () => void (count += 1), stop: async () => undefined }),
    })
    await Promise.all([manager.start('same'), manager.start('same')])
    expect(count).toBe(1)
    await manager.stopAll()
  })

  it('publishes bounded snapshots and cancels the publisher when a pile stops', async () => {
    vi.useFakeTimers()
    const snapshots: Array<{ id: string; value: unknown }> = []
    let version = 0
    const manager = new RuntimeManager({
      snapshotIntervalMs: 100,
      onSnapshot: (id, value) => snapshots.push({ id, value }),
      create: () => ({
        start: async () => undefined,
        stop: async () => undefined,
        snapshot: () => ({ version: ++version }),
      }),
    })

    await manager.start('pile-1')
    await vi.advanceTimersByTimeAsync(99)
    expect(snapshots).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(snapshots).toEqual([{ id: 'pile-1', value: { version: 1 } }])

    await manager.stop('pile-1')
    await vi.advanceTimersByTimeAsync(500)
    expect(snapshots).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('isolates a dropped pile, a malformed pile, and a healthy pile using real runtimes', async () => {
    const platform = new FakePlatform()
    const runtimes: PileRuntime[] = []
    try {
      const port = await platform.listen()
      const gunCode = createGunCode('01')
      const pileCodes = [
        createPileCode('10000000000001'),
        createPileCode('10000000000002'),
        createPileCode('10000000000003'),
      ]
      const clients = pileCodes.map((pileCode) => new TcpClient({
        host: '127.0.0.1', port, pileCode, pileType: 'AC', gunCodes: [gunCode],
        heartbeatIntervalMs: 5_000, loginTimeoutMs: 200, reconnectDelaysMs: [10, 20, 50],
      }))
      runtimes.push(...pileCodes.map((pileCode, index) => new PileRuntime({
        pileCode,
        pileType: 'AC',
        gunCodes: [gunCode],
        billingModel,
        transport: clients[index],
      })))
      await Promise.all(runtimes.map((runtime) => runtime.start()))
      await waitFor(() => platform.frames.filter(({ type }) => type === 0x01).length === 3, 'three pile logins')
      const loginFor = (pileCode: string) => platform.frames.find(({ type, body }) =>
        type === 0x01 && body.subarray(0, 7).toString('hex') === pileCode)!
      const baselineErrors = runtimes.map((runtime) =>
        runtime.protocolEvents.filter(({ direction }) => direction === 'error').length)

      platform.drop(loginFor(pileCodes[0]).socket)
      platform.sendRaw(loginFor(pileCodes[1]).socket, Buffer.from([0x67, 0x01, 0x02]))
      await waitFor(() => pileCodes.slice(0, 2).every((pileCode) =>
        platform.frames.filter(({ type, body }) =>
          type === 0x01 && body.subarray(0, 7).toString('hex') === pileCode).length >= 2), 'affected pile relogins')
      await waitFor(() => clients.every(({ state }) => state === 'online'), 'affected piles online')

      const finalErrors = runtimes.map((runtime) =>
        runtime.protocolEvents.filter(({ direction }) => direction === 'error').length)
      expect(finalErrors[0]).toBeGreaterThan(baselineErrors[0])
      expect(finalErrors[1]).toBeGreaterThan(baselineErrors[1])
      expect(finalErrors[2]).toBe(baselineErrors[2])
      expect(clients.map(({ state }) => state)).toEqual(['online', 'online', 'online'])
      expect(platform.frames.filter(({ type, body }) =>
        type === 0x01 && body.subarray(0, 7).toString('hex') === pileCodes[2])).toHaveLength(1)
    } finally {
      await Promise.all(runtimes.map((runtime) => runtime.stop()))
      await platform.close()
    }
  })

  it('cleans successful runtimes when a concurrent start fails during stopAll', async () => {
    let releaseGood!: () => void
    let rejectBad!: (error: Error) => void
    const goodStarted = new Promise<void>((resolve) => { releaseGood = resolve })
    const badStarted = new Promise<void>((_resolve, reject) => { rejectBad = reject })
    const stopped: string[] = []
    const manager = new RuntimeManager({
      create: (id) => ({
        start: () => id === 'good' ? goodStarted : badStarted,
        stop: async () => void stopped.push(id),
      }),
    })
    const good = manager.start('good')
    const bad = manager.start('bad')
    const stopping = manager.stopAll()
    rejectBad(new Error('bad start'))
    releaseGood()

    await good
    await expect(bad).rejects.toThrow('bad start')
    await expect(stopping).rejects.toThrow('bad start')
    expect(stopped).toEqual(['good'])
    expect(manager.size).toBe(0)
  })
})
