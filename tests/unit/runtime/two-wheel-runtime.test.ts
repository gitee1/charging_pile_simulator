import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { createGunCode, createTwoWheelPileCode } from '../../../src/core/protocol/message-types'
import { decodeTwoWheelFrame, encodeTwoWheelFrame } from '../../../src/core/protocol/two-wheel-frame'
import {
  TwoWheelCommand,
  twoWheelAllPortStatusCodec,
  twoWheelCardBalanceCodec,
  twoWheelCardStartCodec,
  twoWheelCardBalanceResponseCodec,
  twoWheelHeartbeatCodec,
  twoWheelLocalStartCodec,
  twoWheelLocalStartResponseCodec,
  twoWheelParametersCodec,
  twoWheelParametersResponseCodec,
  twoWheelParameterControlResponseCodec,
  twoWheelRemoteStartCodec,
  twoWheelRemoteStartResponseCodec,
  twoWheelRemoteStopCodec,
  twoWheelRemoteStopResponseCodec,
  twoWheelSettlementCodec,
  twoWheelSettlementResponseCodec,
  twoWheelStageReportCodec,
  twoWheelPortStatusCodec,
  twoWheelIntervalCodec,
  twoWheelIntervalResponseCodec,
} from '../../../src/core/protocol/two-wheel-messages'
import { TwoWheelRuntime, type TwoWheelRuntimeOptions } from '../../../src/main/runtime/two-wheel-runtime'
import type { TwoWheelTransport } from '../../../src/main/network/two-wheel-tcp-client'

class FakeTwoWheelTransport extends EventEmitter implements TwoWheelTransport {
  readonly active: { command: number; data: Buffer }[] = []
  readonly responses: { command: number; data: Buffer; sessionId: Buffer }[] = []
  readonly heartbeatIntervals: number[] = []
  readonly state = 'online' as const

  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async sendActive(command: number, data: Buffer): Promise<void> { this.active.push({ command, data: Buffer.from(data) }) }
  async sendResponse(command: number, data: Buffer, sessionId: Buffer): Promise<void> { this.responses.push({ command, data: Buffer.from(data), sessionId: Buffer.from(sessionId) }) }
  setHeartbeatIntervalSeconds(seconds: number): void { this.heartbeatIntervals.push(seconds) }
}

function runtime(transport: FakeTwoWheelTransport, now?: () => number, overrides?: Partial<Pick<TwoWheelRuntimeOptions, 'gunCodes' | 'frameLog' | 'onRealtimeReported'>>) {
  return new TwoWheelRuntime({
    pileCode: createTwoWheelPileCode('1234567890123456'),
    gunCodes: [createGunCode('01'), createGunCode('02')],
    moduleId: '6543210987654321',
    hardwareVersion: 'V1.0.0',
    softwareId: 'SIM10000',
    softwareVersion: 100,
    simNumber: '13800138000000000000',
    transport,
    now,
    onRealtimeReported: vi.fn(),
    ...overrides,
  })
}

async function flushRuntime(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('TwoWheelRuntime', () => {
  it('logs the port number instead of the upload flag from a captured port 3 settlement', async () => {
    const transport = new FakeTwoWheelTransport()
    const appendFrameEvent = vi.fn().mockResolvedValue(undefined)
    const instance = runtime(transport, undefined, { gunCodes: ['01', '02', '03'].map(createGunCode), frameLog: { appendFrameEvent } })
    const rawHex = 'ee34bb00000000000001032612101632044322261210163203261210163216ef002f0000000d02000000000000000000000701e803df'
    const frame = decodeTwoWheelFrame(Buffer.from(rawHex, 'hex'))
    expect(twoWheelSettlementCodec.decode(frame.data)).toMatchObject({ uploadFlag: 1, portNo: 3, stopReason: 7 })
    await instance.start()
    try {
      transport.emit('protocolFrame', { at: 0, direction: 'tx', rawHex, command: frame.command })
      expect(appendFrameEvent).toHaveBeenCalledWith(expect.objectContaining({ gunId: '03', type: TwoWheelCommand.SETTLEMENT, hex: rawHex }))
    } finally {
      await instance.stop()
    }
  })

  it.each([
    {
      name: 'A4 heartbeat', command: TwoWheelCommand.HEARTBEAT, direction: 'tx', gunId: '-',
      data: twoWheelHeartbeatCodec.encode({ mainboardId: '1234567890123456', moduleId: '6543210987654321', signal: 31 }),
    },
    { name: 'A5 heartbeat response', command: TwoWheelCommand.HEARTBEAT_RESPONSE, direction: 'rx', data: Buffer.from([1]), gunId: '-' },
    { name: 'B0 full query', command: TwoWheelCommand.ALL_PORT_STATUS_REQUEST, direction: 'rx', data: Buffer.from([0]), gunId: '-' },
    { name: 'B0 short query', command: TwoWheelCommand.ALL_PORT_STATUS_REQUEST, direction: 'rx', data: Buffer.from([0xfe]), gunId: '-' },
    {
      name: 'B1 all-port status with only port 3 charging', command: TwoWheelCommand.ALL_PORT_STATUS, direction: 'tx', gunId: '-',
      data: twoWheelAllPortStatusCodec.encode({
        overallStatus: 0, inputVoltage: 2200, temperature: 20, portCount: 3, portStates: [0, 0, 1], chargingPortCount: 1,
        ports: [{ portNo: 3, remainingMinutes: 30, remainingSeconds: 0, elapsedMinutes: 1, elapsedSeconds: 0, remainingEnergy: 0, chargedEnergy: 2, instantaneousPower: 1200 }],
      }),
    },
    {
      name: 'B3 port 3 with FF status', command: TwoWheelCommand.PORT_STATUS, direction: 'tx', gunId: '03',
      data: Buffer.concat([Buffer.from([3, 0xff]), Buffer.alloc(34)]),
    },
    { name: 'B6 invalid port', command: TwoWheelCommand.CARD_START, direction: 'tx', data: Buffer.from('ff000000010000000000', 'hex'), gunId: '-' },
    { name: 'B6 card start on port 3', command: TwoWheelCommand.CARD_START, direction: 'tx', data: Buffer.from('03000000010000000000', 'hex'), gunId: '03' },
    { name: 'C0 whole-pile fault', command: TwoWheelCommand.FAULT, direction: 'tx', data: Buffer.from([0xff, 3, 70, 0, 0]), gunId: '-' },
    { name: 'C0 fault on port 3', command: TwoWheelCommand.FAULT, direction: 'tx', data: Buffer.from([3, 3, 70, 0, 0]), gunId: '03' },
    { name: 'C1 whole-pile fault response', command: TwoWheelCommand.FAULT_RESPONSE, direction: 'rx', data: Buffer.from([0, 0xff]), gunId: '-' },
    { name: 'C1 fault response for port 3', command: TwoWheelCommand.FAULT_RESPONSE, direction: 'rx', data: Buffer.from([0, 3]), gunId: '03' },
  ])('logs $name with gun $gunId', async ({ command, direction, data, gunId }) => {
    const transport = new FakeTwoWheelTransport()
    const appendFrameEvent = vi.fn().mockResolvedValue(undefined)
    const instance = runtime(transport, undefined, { gunCodes: ['01', '02', '03'].map(createGunCode), frameLog: { appendFrameEvent } })
    const rawHex = encodeTwoWheelFrame({ command, sessionId: Buffer.alloc(6), data }).toString('hex')
    await instance.start()
    try {
      transport.emit('protocolFrame', { at: 0, direction, rawHex, command })
      expect(appendFrameEvent).toHaveBeenCalledWith(expect.objectContaining({ gunId, type: command, hex: rawHex }))
    } finally {
      await instance.stop()
    }
  })

  it('updates all ports for B0/B1 and only the queried port for B2/B3', async () => {
    const transport = new FakeTwoWheelTransport()
    const onRealtimeReported = vi.fn()
    const sessionId = Buffer.from('010203040506', 'hex')
    let now = Date.parse('2026-12-18T06:45:00.000Z')
    const instance = runtime(transport, () => now, { onRealtimeReported })
    const timestamps = () => instance.snapshot().guns.map((gun) => gun.reportedAt)

    await instance.start()
    try {
      instance.tick()
      await flushRuntime()
      expect(timestamps()).toEqual([undefined, undefined])
      onRealtimeReported.mockClear()
      const activeCount = transport.active.length

      for (const flag of [0, 0xfe]) {
        now += 1000
        transport.emit('frame', { command: TwoWheelCommand.ALL_PORT_STATUS_REQUEST, sessionId, data: Buffer.from([flag]) })
        await flushRuntime()
        expect(transport.responses.at(-1)).toMatchObject({ command: TwoWheelCommand.ALL_PORT_STATUS, sessionId })
        const at = new Date(now).toISOString()
        expect(timestamps()).toEqual([at, at])
      }

      const allPortsAt = new Date(now).toISOString()
      now += 1000
      transport.emit('frame', { command: TwoWheelCommand.PORT_STATUS_REQUEST, sessionId, data: Buffer.from([2]) })
      await flushRuntime()
      expect(transport.responses.at(-1)).toMatchObject({ command: TwoWheelCommand.PORT_STATUS, sessionId })
      expect(timestamps()).toEqual([allPortsAt, new Date(now).toISOString()])
      expect(onRealtimeReported).toHaveBeenCalledTimes(3)
      expect(transport.active).toHaveLength(activeCount)
    } finally {
      await instance.stop()
    }
  })

  it('retains the last status response time if sending the next reply fails', async () => {
    const transport = new FakeTwoWheelTransport()
    const onRealtimeReported = vi.fn()
    let now = Date.parse('2026-12-18T06:45:00.000Z')
    const instance = runtime(transport, () => now, { onRealtimeReported })
    const query = { command: TwoWheelCommand.ALL_PORT_STATUS_REQUEST, sessionId: Buffer.alloc(6), data: Buffer.from([0]) }
    await instance.start()
    try {
      onRealtimeReported.mockClear()
      const lastResponseAt = new Date(now).toISOString()
      transport.emit('frame', query)
      await flushRuntime()

      now += 1000
      vi.spyOn(transport, 'sendResponse').mockRejectedValueOnce(new Error('socket write failed'))
      transport.emit('frame', query)
      await flushRuntime()

      expect(instance.lastProtocolError?.message).toBe('socket write failed')
      expect(instance.snapshot().guns.map((gun) => gun.reportedAt)).toEqual([lastResponseAt, lastResponseAt])
      expect(onRealtimeReported).toHaveBeenCalledTimes(1)
    } finally {
      await instance.stop()
    }
  })

  it('sends local start and settlement frames for independent ports', async () => {
    const transport = new FakeTwoWheelTransport()
    let now = Date.parse('2026-09-17T08:00:00.000Z')
    const instance = runtime(transport, () => now)

    await instance.start()
    try {
      expect(await instance.localStart('01')).toBe(true)
      expect(instance.snapshot().guns[0]).toMatchObject({ portNo: 1, phase: 'charging', startSource: 'local' })
      const localStart = transport.active.find((entry) => entry.command === TwoWheelCommand.LOCAL_START)
      expect(localStart).toBeDefined()
      expect(twoWheelLocalStartCodec.decode(localStart!.data)).toMatchObject({ portNo: 1, status: 1, consumptionType: 4 })

      now += 1_800_000
      expect(await instance.setGear('01', 2)).toBe(true)
      expect(await instance.setGear('01', 2)).toBe(true)
      expect(await instance.setGear('01', 6)).toBe(false)
      expect(await instance.setGear('02', 2)).toBe(false)
      const stageReports = transport.active.filter((entry) => entry.command === TwoWheelCommand.STAGE_REPORT)
      expect(stageReports.map((entry) => twoWheelStageReportCodec.decode(entry.data))).toEqual([
        { portNo: 1, currentStageMinutes: 30, currentGear: 1, nextStageMinutes: 30, nextGear: 2, stagePower: 2000 },
      ])
      transport.emit('frame', { command: TwoWheelCommand.ALL_PORT_STATUS_REQUEST, sessionId: Buffer.alloc(6), data: Buffer.from([0xfe]) })
      await flushRuntime()
      const shortStatus = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.ALL_PORT_STATUS)
      expect(shortStatus).toBeDefined()
      expect(twoWheelAllPortStatusCodec.decode(shortStatus!.data)).toMatchObject({ overallStatus: 0, chargingPortCount: 1, ports: [] })
      transport.emit('frame', { command: TwoWheelCommand.PORT_STATUS_REQUEST, sessionId: Buffer.alloc(6), data: Buffer.from([1]) })
      await flushRuntime()
      const statusResponse = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.PORT_STATUS)
      expect(statusResponse).toBeDefined()
      expect(twoWheelPortStatusCodec.decode(statusResponse!.data)).toMatchObject({ portNo: 1, gear: 1, instantaneousPower: 2000, chargedEnergy: 50, amount: 0 })

      now += 900_000
      expect(await instance.localStart('02')).toBe(true)
      expect(instance.snapshot().guns).toHaveLength(2)
      expect(await instance.localStop('01')).toBe(true)
      const settlement = [...transport.active].reverse().find((entry) => entry.command === TwoWheelCommand.SETTLEMENT)
      expect(settlement).toBeDefined()
      expect(twoWheelSettlementCodec.decode(settlement!.data)).toMatchObject({ portNo: 1, stopReason: 1, gear: 2, endPower: 2000, chargedEnergy: 100, amount: 0 })
    } finally {
      await instance.stop()
    }
  })

  it('changes measured power without sending C2 or starting a countdown for platform billing', async () => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      transport.emit('frame', {
        command: TwoWheelCommand.REMOTE_START, sessionId: Buffer.alloc(6),
        data: twoWheelRemoteStartCodec.encode({ portNo: 2, orderNo: '2026121016320443', chargeType: 4, consumptionType: 2, durationOrEnergy: 0, cardNo: 0, cardBalance: 0 }),
      })
      await flushRuntime()
      expect(await instance.setGear('02', 5)).toBe(true)
      expect(transport.active.some((entry) => entry.command === TwoWheelCommand.STAGE_REPORT)).toBe(false)
      const realtime = transport.active.filter((entry) => entry.command === TwoWheelCommand.ALL_PORT_STATUS).at(-1)!
      expect(twoWheelAllPortStatusCodec.decode(realtime.data)).toMatchObject({ ports: [{ portNo: 2, instantaneousPower: 5000 }] })
    } finally {
      await instance.stop()
    }
  })

  it('keeps automotive-only controls outside the two-wheel runtime', async () => {
    const instance = runtime(new FakeTwoWheelTransport())

    await expect(instance.takeGun('01')).rejects.toThrow('两轮充电桩没有取枪操作')
    await expect(instance.plugIn('01')).rejects.toThrow('两轮充电桩没有插枪操作')
    await expect(instance.beginAuthorization('01', 'vin', 'LDC613P23A1234567')).rejects.toThrow('两轮充电桩不支持 VIN 启动')
  })

  it('handles online-card B6/D1/B7 and releases a remotely stopped port only after BC', async () => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      const card = Buffer.from('01020304', 'hex')
      const cardNo = card.readUInt32LE(0)
      expect(await instance.beginAuthorization('01', 'card', card)).toBe(true)
      expect(twoWheelCardStartCodec.decode(transport.active.find((entry) => entry.command === TwoWheelCommand.CARD_START)!.data)).toMatchObject({ portNo: 1, cardNo, amount: 10 })
      expect(twoWheelCardBalanceCodec.decode(transport.active.find((entry) => entry.command === TwoWheelCommand.CARD_BALANCE)!.data)).toEqual({ controlType: 0, cardNo })

      const startSession = Buffer.from('010203040506', 'hex')
      transport.emit('frame', { command: TwoWheelCommand.CARD_BALANCE_RESPONSE, sessionId: Buffer.alloc(6), data: twoWheelCardBalanceResponseCodec.encode({ controlType: 0, cardNo, balance: 100 }) })
      transport.emit('frame', { command: TwoWheelCommand.REMOTE_START, sessionId: startSession, data: twoWheelRemoteStartCodec.encode({ portNo: 1, orderNo: '2026091700010001', chargeType: 0, consumptionType: 3, durationOrEnergy: 60, cardNo, cardBalance: 100 }) })
      await flushRuntime()
      const startResponse = transport.responses.find((entry) => entry.command === TwoWheelCommand.REMOTE_START_RESPONSE)
      expect(startResponse).toBeDefined()
      expect(startResponse?.sessionId).toEqual(startSession)
      expect(twoWheelRemoteStartResponseCodec.decode(startResponse!.data)).toEqual({ controlType: 0, portNo: 1 })
      expect(instance.snapshot().guns[0]).toMatchObject({ phase: 'charging', startSource: 'card' })

      const stopSession = Buffer.from('0a0b0c0d0e0f', 'hex')
      transport.emit('frame', { command: TwoWheelCommand.REMOTE_STOP, sessionId: stopSession, data: twoWheelRemoteStopCodec.encode({ portNo: 1 }) })
      await flushRuntime()
      const stopResponse = transport.responses.find((entry) => entry.command === TwoWheelCommand.REMOTE_STOP_RESPONSE)
      expect(stopResponse).toBeDefined()
      expect(stopResponse?.sessionId).toEqual(stopSession)
      expect(twoWheelRemoteStopResponseCodec.decode(stopResponse!.data)).toEqual({ controlType: 10, portNo: 1 })
      const settlement = [...transport.active].reverse().find((entry) => entry.command === TwoWheelCommand.SETTLEMENT)
      expect(settlement).toBeDefined()
      const settlementValue = twoWheelSettlementCodec.decode(settlement!.data)
      expect(instance.snapshot().guns[0]).toMatchObject({ phase: 'settlement-pending', orderNo: settlementValue.orderNo })
      expect(instance.listOrders()).toEqual([expect.objectContaining({ orderId: settlementValue.orderNo, status: 'pending' })])

      transport.emit('frame', { command: TwoWheelCommand.SETTLEMENT_RESPONSE, sessionId: Buffer.alloc(6), data: twoWheelSettlementResponseCodec.encode({ result: 0, portNo: 1 }) })
      await flushRuntime()
      expect(instance.snapshot().guns[0]).toMatchObject({ phase: 'idle' })
      expect(instance.listOrders()).toEqual([expect.objectContaining({ orderId: settlementValue.orderNo, status: 'confirmed' })])
    } finally {
      await instance.stop()
    }
  })

  it('accepts B5 and applies C3 parameters without registering an automotive scenario', async () => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      expect(await instance.localStart('01')).toBe(true)
      transport.emit('frame', { command: TwoWheelCommand.LOCAL_START_RESPONSE, sessionId: Buffer.alloc(6), data: twoWheelLocalStartResponseCodec.encode({ result: 0, portNo: 1 }) })
      await flushRuntime()
      const parameters = {
        mode: 1,
        volume: 6,
        localCoinMinutes: 120,
        localCardMinutes: 180,
        cardFee: 20,
        cardRefund: 1,
        gearPower: [500, 1000, 1500, 2000, 2500],
        stageRatio: [100, 90, 80, 70, 60],
        fullStop: 1,
        floatPower: 100,
        floatSeconds: 1800,
        deductionSeconds: 300,
        password: 8888,
        temperatureProtection: 80,
        extendedGearPower: [3000, 3000, 3000],
        extendedStageRatio: [50, 50, 50],
      } as const
      transport.emit('frame', { command: TwoWheelCommand.SET_PARAMETERS, sessionId: Buffer.from('010203040506', 'hex'), data: twoWheelParametersCodec.encode(parameters) })
      await flushRuntime()
      const parameterResponse = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.SET_PARAMETERS_RESPONSE)
      expect(parameterResponse).toBeDefined()
      expect(parameterResponse?.sessionId).toEqual(Buffer.from('010203040506', 'hex'))
      expect(twoWheelParameterControlResponseCodec.decode(twoWheelParameterControlResponseCodec.encode(parameters))).toEqual(parameters)
      expect(instance.snapshot().guns[0]).toMatchObject({ instantaneousPower: 500 })
      expect(instance.activeGearPower).toEqual(parameters.gearPower)
    } finally {
      await instance.stop()
    }
  })

  it.each([
    [1, 'mode'],
    [2, 'volume'],
    [3, 'localCoinMinutes'],
    [4, 'localCardMinutes'],
    [5, 'cardFee'],
    [6, 'cardRefund'],
    [7, 'gearPower'],
    [8, 'stageRatio'],
    [9, 'fullStop'],
    [10, 'floatPower'],
    [11, 'floatSeconds'],
    [12, 'deductionSeconds'],
    [13, 'temperatureProtection'],
  ] as const)('returns C4 error %i for invalid C3 %s', async (result, field) => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      const valid = {
        mode: 0,
        volume: 4,
        localCoinMinutes: 240,
        localCardMinutes: 240,
        cardFee: 10,
        cardRefund: 0,
        gearPower: [1000, 2000, 3000, 4000, 5000],
        stageRatio: [100, 100, 100, 100, 100],
        fullStop: 1,
        floatPower: 100,
        floatSeconds: 1800,
        deductionSeconds: 300,
        password: 8888,
        temperatureProtection: 0xff,
        extendedGearPower: [1000, 1000, 1000],
        extendedStageRatio: [100, 100, 100],
      } as const
      const body = twoWheelParametersCodec.encode(valid)
      switch (result) {
        case 1: body[0] = 3; break
        case 2: body[1] = 9; break
        case 3: body.writeUInt16LE(1000, 2); break
        case 4: body.writeUInt16LE(1000, 4); break
        case 5: body[6] = 251; break
        case 6: body[7] = 2; break
        case 7: body.writeUInt16LE(1000, 10); break
        case 8: body[18] = 99; break
        case 9: body[23] = 2; break
        case 10: body.writeUInt16LE(9, 24); break
        case 11: body.writeUInt16LE(119, 26); break
        case 12: body.writeUInt16LE(4, 28); break
        case 13: body[32] = 49; break
      }
      transport.emit('frame', { command: TwoWheelCommand.SET_PARAMETERS, sessionId: Buffer.from('010203040506', 'hex'), data: body })
      await flushRuntime()
      const response = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.SET_PARAMETERS_RESPONSE)
      expect(response).toBeDefined()
      expect(twoWheelParametersResponseCodec.decode(response!.data)).toEqual({ result })
      expect(field).toBeTruthy()
    } finally {
      await instance.stop()
    }
  })

  it('applies A6 heartbeat intervals and acknowledges them with A7', async () => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      const sessionId = Buffer.from('010203040506', 'hex')
      transport.emit('frame', { command: TwoWheelCommand.HEARTBEAT_INTERVAL, sessionId, data: twoWheelIntervalCodec.encode({ intervalSeconds: 37 }) })
      await flushRuntime()
      expect(transport.heartbeatIntervals).toEqual([37])
      const response = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.HEARTBEAT_INTERVAL_RESPONSE)
      expect(response).toBeDefined()
      expect(response?.sessionId).toEqual(sessionId)
      expect(twoWheelIntervalResponseCodec.decode(response!.data)).toEqual({ result: 0 })
    } finally {
      await instance.stop()
    }
  })
})
