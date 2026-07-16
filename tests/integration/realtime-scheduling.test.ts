import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  billingModelVerifyResponseCodec,
  billingModelResponseCodec,
  createGunCode,
  createPileCode,
  MessageType,
  remoteStartRequestCodec,
  remoteStopRequestCodec,
  realtimeRequestCodec,
} from '../../src/core/protocol/messages'
import { GunRuntime } from '../../src/main/runtime/gun-runtime'
import { PileRuntime } from '../../src/main/runtime/pile-runtime'

afterEach(() => {
  vi.useRealTimers()
})

describe('real-time scheduling', () => {
  it('uses five minutes while idle and fifteen seconds while charging', async () => {
    vi.useFakeTimers()
    const sent: number[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'AC',
      send: async (message) => void sent.push(message.type),
    })

    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(sent).toEqual([MessageType.REALTIME_DATA])

    runtime.setCharging(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent.slice(-1)).toEqual([MessageType.REALTIME_DATA])
    runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends DC BMS demand and information only for charging DC guns', async () => {
    vi.useFakeTimers()
    const sent: number[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'DC',
      send: async (message) => void sent.push(message.type),
    })
    runtime.setCharging(true)
    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent).toEqual([0x13, 0x23, 0x25])
  })

  it('cancels cadence on disconnect and restores one copy of each DC stream after relogin', async () => {
    vi.useFakeTimers()
    class Transport extends EventEmitter {
      readonly writes: number[] = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number): Promise<number> {
        this.writes.push(type)
        return this.writes.length - 1
      }
      async writeResponse(): Promise<void> {}
    }
    const transport = new Transport()
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode: createPileCode('10000000000001'),
      pileType: 'DC',
      gunCodes: [gunCode],
      transport,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    runtime.guns.get(gunCode)?.setCharging(true)
    await vi.advanceTimersByTimeAsync(15_000)
    const periodic = () => transport.writes.filter((type) => [0x13, 0x23, 0x25].includes(type))
    expect(periodic()).toEqual([0x13, 0x23, 0x25])

    transport.emit('recovering', new Error('socket dropped'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(periodic()).toHaveLength(3)

    transport.emit('online')
    transport.emit('online')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(periodic()).toEqual([0x13, 0x23, 0x25, 0x13, 0x23, 0x25])
    await runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps remote and local starts gated until the billing model verifies', async () => {
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [gunCode],
      transport,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never,
        sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never,
        peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never,
        flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never,
        valleyServiceRate: 1n as never,
        lossPercent: 0 as never,
        periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    transport.emit('frame', {
      sequence: 91,
      encryption: 0,
      type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId: Buffer.alloc(16, 1),
        pileCode,
        gunCode,
        logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8),
        balance: 100n,
      }),
    })
    await Promise.resolve()
    expect(transport.writes.at(-1)).toMatchObject({ sequence: 91, type: 0x33 })
    expect(await runtime.beginAuthorization(gunCode, 'card', Buffer.alloc(8))).toBe(false)
    expect(await runtime.beginAuthorization(gunCode, 'vin', 'SIMULATOR00000001')).toBe(false)
    expect(transport.writes.filter((entry) => entry.type === 0x31)).toHaveLength(0)

    transport.emit('frame', {
      sequence: 92,
      encryption: 0,
      type: 0x06,
      body: billingModelVerifyResponseCodec.encode({
        pileCode,
        modelCode: '0001' as never,
        result: 0,
      }),
    })
    await Promise.resolve()
    expect(runtime.billingModelValid).toBe(true)
    await runtime.stop()
  })

  it('reuses platform request sequences for valid remote start and stop responses', async () => {
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer; active: boolean }> = []
      private nextActive = 0
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        const sequence = this.nextActive++
        this.writes.push({ sequence, type, body, active: true })
        return sequence
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body, active: false })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const model = {
      modelCode: '0001' as never,
      sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
      peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
      flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
      valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
      lossPercent: 0 as never, periods: Array(48).fill(0) as never,
    }
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model })
    await runtime.start()
    transport.emit('frame', {
      sequence: 90, encryption: 0, type: 0x06,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    const gun = runtime.guns.get(gunCode)!
    await gun.dispatch({ type: 'plugIn', now: Date.now() })
    const activeBeforeStart = transport.writes.filter(({ active }) => active).length
    transport.emit('frame', {
      sequence: 700,
      encryption: 0,
      type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId: Buffer.from('11111111111111111111111111111111', 'hex'),
        pileCode,
        gunCode,
        logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8),
        balance: 100n,
      }),
    })
    await vi.waitFor(() => expect(transport.writes.some(({ type }) => type === 0x33)).toBe(true))
    expect(transport.writes.find(({ type }) => type === 0x33)).toMatchObject({ sequence: 700, active: false })
    expect(transport.writes.filter(({ active }) => active).length).toBe(activeBeforeStart)

    await gun.dispatch({ type: 'enterCharging', now: Date.now() + 1 })
    const writesBeforeStop = transport.writes.length
    transport.emit('frame', {
      sequence: 701,
      encryption: 0,
      type: 0x36,
      body: remoteStopRequestCodec.encode({ pileCode, gunCode }),
    })
    await vi.waitFor(() => expect(transport.writes.some(({ type }) => type === 0x35)).toBe(true))
    expect(transport.writes.find(({ type }) => type === 0x35)).toMatchObject({ sequence: 701, active: false })
    await vi.waitFor(() => expect(transport.writes.slice(writesBeforeStop).map(({ type }) => type)).toEqual([0x35, 0x13, 0x3b]))
    await runtime.stop()
  })

  it('requests an inconsistent model once, records illegal responses, and accepts 0x0A', async () => {
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const model = {
      modelCode: '0001' as never,
      sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
      peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
      flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
      valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
      lossPercent: 0 as never, periods: Array(48).fill(0) as never,
    }
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model })
    await runtime.start()
    const inconsistent = billingModelVerifyResponseCodec.encode({
      pileCode, modelCode: '0002' as never, result: 1,
    })
    transport.emit('frame', { sequence: 1, encryption: 0, type: 0x06, body: inconsistent })
    transport.emit('frame', { sequence: 2, encryption: 0, type: 0x06, body: inconsistent })
    await Promise.resolve()
    expect(transport.writes.filter((entry) => entry.type === 0x09)).toHaveLength(1)

    transport.emit('frame', { sequence: 3, encryption: 0, type: 0x06, body: Buffer.alloc(1) })
    await Promise.resolve()
    expect(runtime.billingModelValid).toBe(false)
    expect(runtime.protocolEvents.some((entry) => entry.direction === 'error')).toBe(true)

    transport.emit('frame', {
      sequence: 4, encryption: 0, type: 0x0a,
      body: billingModelResponseCodec.encode({ pileCode, ...model }),
    })
    await Promise.resolve()
    expect(runtime.billingModelValid).toBe(true)

    transport.emit('frame', {
      sequence: 555, encryption: 0, type: 0x12,
      body: realtimeRequestCodec.encode({ pileCode, gunCode }),
    })
    await Promise.resolve()
    expect(transport.writes.at(-1)).toMatchObject({ sequence: 555, type: 0x13 })
    await runtime.stop()
  })

  it('keeps a valid billing gate open after malformed non-model or wrong-gun business frames', async () => {
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const model = {
      modelCode: '0001' as never,
      sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
      peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
      flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
      valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
      lossPercent: 0 as never, periods: Array(48).fill(0) as never,
    }
    const runtime = new PileRuntime({ pileCode, pileType: 'AC', gunCodes: [gunCode], transport, billingModel: model })
    await runtime.start()
    transport.emit('frame', {
      sequence: 1, encryption: 0, type: 0x06,
      body: billingModelVerifyResponseCodec.encode({ pileCode, modelCode: model.modelCode, result: 0 }),
    })
    await vi.waitFor(() => expect(runtime.billingModelValid).toBe(true))

    transport.emit('frame', { sequence: 2, encryption: 0, type: 0x12, body: Buffer.alloc(1) })
    transport.emit('frame', {
      sequence: 3, encryption: 0, type: 0x36,
      body: remoteStopRequestCodec.encode({ pileCode, gunCode: createGunCode('02') }),
    })
    await vi.waitFor(() => expect(runtime.protocolEvents.filter(({ direction }) => direction === 'error').length).toBeGreaterThanOrEqual(2))
    expect(runtime.billingModelValid).toBe(true)

    await runtime.plugIn(gunCode)
    transport.emit('frame', {
      sequence: 4, encryption: 0, type: 0x34,
      body: remoteStartRequestCodec.encode({
        transactionId: Buffer.from('11111111111111111111111111111111', 'hex'),
        pileCode, gunCode, logicalCard: '0000000000000001' as never,
        physicalCard: Buffer.alloc(8), balance: 1_000_000n,
      }),
    })
    await vi.waitFor(() => expect(transport.writes.some(({ sequence, type }) => sequence === 4 && type === 0x33)).toBe(true))
    expect(runtime.guns.get(gunCode)?.gunState.phase).toBe('starting')
    await runtime.stop()
  })

  it('throttles UI snapshots without dropping protocol events', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    class Transport extends EventEmitter {
      readonly writes: Array<{ sequence: number; type: number; body: Buffer }> = []
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(type: number, body: Buffer): Promise<number> {
        this.writes.push({ sequence: this.writes.length, type, body })
        return this.writes.length - 1
      }
      async writeResponse(sequence: number, type: number, body: Buffer): Promise<void> {
        this.writes.push({ sequence, type, body })
      }
    }
    const transport = new Transport()
    const pileCode = createPileCode('10000000000001')
    const gunCode = createGunCode('01')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [gunCode],
      transport,
      snapshotIntervalMs: 250,
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    const body = realtimeRequestCodec.encode({ pileCode, gunCode })
    transport.emit('frame', { sequence: 701, encryption: 0, type: 0x12, body })
    transport.emit('frame', { sequence: 702, encryption: 0, type: 0x12, body })
    await Promise.resolve()

    expect(runtime.snapshot()).toBeDefined()
    expect(runtime.snapshot()).toBeUndefined()
    expect(runtime.protocolEvents.filter(({ direction, type }) => direction === 'in' && type === 0x12)).toHaveLength(2)
    expect(runtime.protocolEvents.filter(({ direction, type }) => direction === 'out' && type === 0x13)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(250)
    expect(runtime.snapshot()).toBeDefined()
    await runtime.stop()
  })

  it('records an online initialization write failure instead of leaking a rejected listener promise', async () => {
    class Transport extends EventEmitter {
      async start(): Promise<void> { this.emit('online') }
      async stop(): Promise<void> {}
      async writeActive(): Promise<number> { throw new Error('verify write failed') }
      async writeResponse(): Promise<void> {}
    }
    const pileCode = createPileCode('10000000000001')
    const runtime = new PileRuntime({
      pileCode,
      pileType: 'AC',
      gunCodes: [createGunCode('01')],
      transport: new Transport(),
      billingModel: {
        modelCode: '0001' as never,
        sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
        peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
        flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
        valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
        lossPercent: 0 as never, periods: Array(48).fill(0) as never,
      },
    })
    await runtime.start()
    await vi.waitFor(() => expect(runtime.protocolEvents).toContainEqual(expect.objectContaining({
      direction: 'error', detail: 'verify write failed',
    })))
    await runtime.stop()
  })

  it('records periodic write failures and retains one cadence timer', async () => {
    vi.useFakeTimers()
    const events: string[] = []
    const runtime = new GunRuntime({
      pileCode: createPileCode('10000000000001'),
      gunCode: createGunCode('01'),
      pileType: 'AC',
      send: async () => { throw new Error('periodic write failed') },
      onEvent: ({ event }) => events.push(`${event.kind}: ${event.detail}`),
    })
    runtime.startPeriodic()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(events).toEqual(['periodic-send-failed: periodic write failed'])
    expect(vi.getTimerCount()).toBe(1)
    runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
})
