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
  it('runs ten mixed AC/DC pile runtimes over real TCP, rejects the eleventh, and releases capacity', async () => {
    const platform = new FakePlatform()
    const runtimes = new Map<string, PileRuntime>()
    const pileCodes = Array.from({ length: 11 }, (_, index) =>
      createPileCode(`1000000000${String(index + 1).padStart(4, '0')}`))
    try {
      const port = await platform.listen()
      const manager = new RuntimeManager({
        create: (id) => {
          const index = Number(id.slice(5))
          const pileCode = pileCodes[index]!
          const runtime = new PileRuntime({
            pileCode,
            pileType: index % 2 === 0 ? 'AC' : 'DC',
            gunCodes: [createGunCode('01'), createGunCode('02')],
            billingModel,
            transport: new TcpClient({
              host: '127.0.0.1', port, pileCode,
              pileType: index % 2 === 0 ? 'AC' : 'DC',
              gunCodes: [createGunCode('01'), createGunCode('02')],
              heartbeatIntervalMs: 60_000, loginTimeoutMs: 500, reconnectDelaysMs: [],
            }),
          })
          runtimes.set(id, runtime)
          return runtime
        },
      })
      await Promise.all(Array.from({ length: 10 }, (_, index) => manager.start(`pile-${index}`)))
      await platform.waitForConnections(10)
      expect(platform.frames.filter(({ type }) => type === 0x01)).toHaveLength(10)
      expect([...runtimes.values()].map((runtime) => runtime.options.pileType)).toEqual([
        'AC', 'DC', 'AC', 'DC', 'AC', 'DC', 'AC', 'DC', 'AC', 'DC',
      ])
      await expect(manager.start('pile-10')).rejects.toBeInstanceOf(RuntimeCapacityError)
      await manager.stop('pile-0')
      await manager.start('pile-10')
      await waitFor(() => platform.frames.filter(({ type }) => type === 0x01).length === 11, 'replacement pile login')
      expect(manager.size).toBe(10)
      await manager.stopAll()
      expect(manager.size).toBe(0)
    } finally {
      await Promise.all([...runtimes.values()].map((runtime) => runtime.stop()))
      await platform.close()
    }
  })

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

  it('serializes stop then replacement start for the same pile', async () => {
    const events: string[] = []
    let releaseStop!: () => void
    const stopGate = new Promise<void>((resolve) => { releaseStop = resolve })
    let generation = 0
    const manager = new RuntimeManager({
      create: () => {
        const current = ++generation
        return {
          start: async () => void events.push(`start-${current}`),
          stop: async () => {
            events.push(`stop-begin-${current}`)
            await stopGate
            events.push(`stop-end-${current}`)
          },
        }
      },
    })
    await manager.start('same')
    const stopping = manager.stop('same')
    await vi.waitFor(() => expect(events).toContain('stop-begin-1'))
    const restarting = manager.start('same')
    await Promise.resolve()
    expect(events).not.toContain('start-2')
    releaseStop()
    await Promise.all([stopping, restarting])
    expect(events).toEqual(['start-1', 'stop-begin-1', 'stop-end-1', 'start-2'])
    await manager.stopAll()
  })

  it('rejects new starts during stopAll and returns with no live runtimes', async () => {
    let releaseStop!: () => void
    const stopGate = new Promise<void>((resolve) => { releaseStop = resolve })
    const events: string[] = []
    const manager = new RuntimeManager({
      create: (id) => ({
        start: async () => void events.push(`start-${id}`),
        stop: async () => {
          events.push(`stop-${id}`)
          if (id === 'old') await stopGate
        },
      }),
    })
    await manager.start('old')
    const stoppingAll = manager.stopAll()
    await vi.waitFor(() => expect(events).toContain('stop-old'))
    await expect(manager.start('new')).rejects.toThrow('shutting down')
    expect(events).not.toContain('start-new')
    releaseStop()
    await stoppingAll
    expect(manager.size).toBe(0)
  })

  it('shares one stopAll flight through completion and rejection', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const manager = new RuntimeManager({
      create: () => ({ start: async () => undefined, stop: () => gate }),
    })
    await manager.start('pile')
    const first = manager.stopAll()
    const duplicate = manager.stopAll()
    expect(duplicate).toBe(first)
    let settled = false
    void duplicate.finally(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    await Promise.all([first, duplicate])

    const failure = new Error('stop failed')
    const failing = new RuntimeManager({
      create: () => ({ start: async () => undefined, stop: async () => { throw failure } }),
    })
    await failing.start('pile')
    const failedFirst = failing.stopAll()
    const failedDuplicate = failing.stopAll()
    expect(failedDuplicate).toBe(failedFirst)
    await expect(failedFirst).rejects.toBe(failure)
    await expect(failedDuplicate).rejects.toBe(failure)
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

  it('contains snapshot observer failures and keeps publishing', async () => {
    vi.useFakeTimers()
    let snapshots = 0
    const observerErrors: unknown[] = []
    const manager = new RuntimeManager({
      snapshotIntervalMs: 10,
      onSnapshot: () => {
        snapshots += 1
        throw new Error('renderer gone')
      },
      onObserverError: (error) => observerErrors.push(error),
      create: () => ({
        start: async () => undefined,
        stop: async () => undefined,
        snapshot: () => ({ online: true }),
      }),
    })
    await manager.start('pile')
    await vi.advanceTimersByTimeAsync(30)
    expect(snapshots).toBe(3)
    expect(observerErrors).toHaveLength(3)
    await manager.stopAll()
  })

  it('contains runtime snapshot failures and continues later ticks', async () => {
    vi.useFakeTimers()
    let calls = 0
    const observerErrors: unknown[] = []
    const published: unknown[] = []
    const manager = new RuntimeManager({
      snapshotIntervalMs: 10,
      onSnapshot: (_id, snapshot) => published.push(snapshot),
      onObserverError: (error) => observerErrors.push(error),
      create: () => ({
        start: async () => undefined,
        stop: async () => undefined,
        snapshot: () => {
          calls += 1
          if (calls === 1) throw new Error('snapshot failed')
          return { calls }
        },
      }),
    })
    await manager.start('pile')
    await vi.advanceTimersByTimeAsync(20)
    expect(observerErrors).toHaveLength(1)
    expect(published).toEqual([{ calls: 2 }])
    await manager.stopAll()
  })

  it('bounds asynchronous snapshot observers to one flight and survives rejected diagnostics', async () => {
    vi.useFakeTimers()
    let release!: () => void
    let active = 0
    let maxActive = 0
    let calls = 0
    const manager = new RuntimeManager({
      snapshotIntervalMs: 10,
      onSnapshot: async () => {
        calls += 1
        active += 1
        maxActive = Math.max(maxActive, active)
        if (calls === 1) await new Promise<void>((resolve) => { release = resolve })
        active -= 1
        if (calls === 2) throw new Error('renderer rejected')
      },
      onObserverError: async () => { throw new Error('diagnostic rejected') },
      create: () => ({ start: async () => undefined, stop: async () => undefined, snapshot: () => ({ ok: true }) }),
    })
    await manager.start('pile')
    await vi.advanceTimersByTimeAsync(50)
    expect(calls).toBe(1)
    release()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(20)
    expect(maxActive).toBe(1)
    expect(calls).toBeGreaterThanOrEqual(2)
    await manager.stopAll()
  })

  it('drops a never-settling snapshot flight from manager ownership when stopped', async () => {
    vi.useFakeTimers()
    const manager = new RuntimeManager({
      snapshotIntervalMs: 10,
      onSnapshot: () => new Promise<void>(() => undefined),
      create: () => ({ start: async () => undefined, stop: async () => undefined, snapshot: () => ({ ok: true }) }),
    })
    await manager.start('pile')
    await vi.advanceTimersByTimeAsync(10)
    const flights = (manager as unknown as { snapshotFlights: Map<string, unknown> }).snapshotFlights
    expect(flights.size).toBe(1)
    await manager.stop('pile')
    expect(flights.size).toBe(0)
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
      expect(runtimes[1]!.protocolEvents).toContainEqual(expect.objectContaining({
        direction: 'in', crc: 'not-checked', rawHex: '670102', detail: 'BAD_START',
      }))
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
