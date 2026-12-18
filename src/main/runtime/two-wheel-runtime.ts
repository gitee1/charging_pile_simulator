import { Buffer } from 'node:buffer'

import { TWO_WHEEL_STANDARD_GEAR_COUNT } from '../../core/domain/pile-fields'
import type { TwoWheelPileCode, GunCode } from '../../core/protocol/message-types'
import { decodeTwoWheelFrame } from '../../core/protocol/two-wheel-frame'
import {
  TwoWheelCommand,
  twoWheelCodecMap,
  twoWheelAllPortStatusRequestCodec,
  twoWheelAllPortStatusCodec,
  twoWheelPortRequestCodec,
  twoWheelPortStatusCodec,
  twoWheelFaultCodec,
  twoWheelLocalStartCodec,
  twoWheelLocalStartResponseCodec,
  twoWheelCardStartCodec,
  twoWheelCardStartFailureCodec,
  twoWheelRemoteStartCodec,
  twoWheelRemoteStartResponseCodec,
  twoWheelRemoteStopCodec,
  twoWheelRemoteStopResponseCodec,
  twoWheelRemoteControlCodec,
  twoWheelRemoteControlResponseCodec,
  twoWheelSettlementCodec,
  twoWheelSettlementResponseCodec,
  twoWheelFaultResponseCodec,
  twoWheelStageReportCodec,
  twoWheelIntervalCodec,
  twoWheelIntervalResponseCodec,
  twoWheelParametersCodec,
  twoWheelParameterErrorCode,
  twoWheelParametersResponseCodec,
  twoWheelParameterControlCodec,
  twoWheelParameterControlResponseCodec,
  twoWheelPlatformParameterCodec,
  twoWheelCardBalanceCodec,
  twoWheelCardBalanceResponseCodec,
  twoWheelTimeResponseCodec,
  twoWheelTimeRequestCodec,
  type TwoWheelAllPortStatus,
  type TwoWheelParameters,
  type TwoWheelPortStatus,
  type TwoWheelSettlement,
} from '../../core/protocol/two-wheel-messages'
import { TWO_WHEEL_STOP_REASON, TwoWheelPortMachine, type TwoWheelFaultKind, type TwoWheelPortSnapshot, type TwoWheelSettlementSnapshot } from '../../core/domain/two-wheel-port-machine'
import { TwoWheelTcpClient, type TwoWheelProtocolFrameEvent, type TwoWheelTcpClientState, type TwoWheelTransport } from '../network/two-wheel-tcp-client'
import type { SessionLog } from '../persistence/session-log'

export interface TwoWheelRuntimeOptions {
  readonly pileCode: TwoWheelPileCode
  readonly gunCodes: readonly GunCode[]
  readonly protocolVersion?: number
  readonly host?: string
  readonly port?: number
  readonly moduleId: string
  readonly hardwareVersion: string
  readonly softwareId: string
  readonly softwareVersion: number
  readonly simNumber: string
  readonly signal?: number
  readonly parameters?: TwoWheelParameters
  readonly loginTimeoutSeconds?: number
  readonly heartbeatIntervalSeconds?: number
  readonly reportIntervalSeconds?: number
  readonly reconnectDelaysSeconds?: readonly number[]
  readonly transport?: TwoWheelTransport
  readonly now?: () => number
  readonly frameLog?: Pick<SessionLog, 'appendFrameEvent'>
  readonly eventLog?: Pick<SessionLog, 'appendBusinessEvent'>
  readonly onRealtimeReported?: (runtime: TwoWheelRuntime) => void | Promise<void>
}

interface TwoWheelRuntimePortSnapshot extends TwoWheelPortSnapshot {
  readonly gunCode: string
  readonly reportedAt?: string
}

export interface TwoWheelRuntimeSnapshot {
  readonly at: number
  readonly ports: readonly TwoWheelRuntimePortSnapshot[]
  readonly guns: readonly TwoWheelRuntimePortSnapshot[]
}

interface TwoWheelOrder {
  readonly orderId: string
  readonly status: 'pending' | 'confirmed'
  readonly portNo: number
  readonly startTime: string
  readonly endTime: string
  readonly chargedEnergy: number
  readonly amount: number
  readonly createdAt: number
}

interface PendingCardStart {
  readonly cardNo: number
  readonly amount: number
}

const DEFAULT_PARAMETERS: TwoWheelParameters = {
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
}



export class TwoWheelRuntime {
  readonly ports = new Map<number, TwoWheelPortMachine>()
  readonly guns = new Map<GunCode, TwoWheelPortMachine>()
  private readonly now: () => number
  private readonly transport: TwoWheelTransport
  private readonly reportIntervalMs: number
  private readonly eventLog?: Pick<SessionLog, 'appendBusinessEvent'>
  private reportTimer?: ReturnType<typeof setTimeout>
  private started = false
  private frameListener?: (frame: unknown) => void
  private onlineListener?: () => void
  private readonly orders = new Map<string, TwoWheelOrder>()
  private readonly cardBalances = new Map<number, number>()
  private readonly pendingCardStarts = new Map<number, PendingCardStart>()
  private readonly pendingLocalStarts = new Set<number>()
  private readonly lastStatusResponseAt = new Map<number, string>()
  private parameters: TwoWheelParameters = cloneParameters(DEFAULT_PARAMETERS)
  private protocolError?: Error

  constructor(readonly options: TwoWheelRuntimeOptions) {
    this.now = options.now ?? Date.now
    this.eventLog = options.eventLog
    this.reportIntervalMs = Math.max(250, (options.reportIntervalSeconds ?? 15) * 1_000)
    if (options.gunCodes.length < 1 || options.gunCodes.length > 8) throw new RangeError('A two-wheel charger must have from one to eight ports')
    this.parameters = cloneParameters(options.parameters ?? DEFAULT_PARAMETERS)
    const client = options.transport ?? new TwoWheelTcpClient({
      host: options.host ?? '127.0.0.1',
      port: options.port ?? 9000,
      pileCode: options.pileCode,
      moduleId: options.moduleId,
      hardwareVersion: options.hardwareVersion,
      softwareId: options.softwareId,
      softwareVersion: options.softwareVersion,
      simNumber: options.simNumber,
      signal: options.signal,
      loginTimeoutMs: (options.loginTimeoutSeconds ?? 10) * 1_000,
      heartbeatIntervalMs: (options.heartbeatIntervalSeconds ?? 10) * 1_000,
      reconnectDelaysMs: (options.reconnectDelaysSeconds ?? [1, 2, 5, 10, 30]).map((delay) => delay * 1_000),
      now: this.now,
    })
    this.transport = client
    for (const gunCode of options.gunCodes) {
      const portNo = Number(gunCode)
      if (!Number.isInteger(portNo) || portNo < 1 || portNo > 255) throw new RangeError(`Invalid two-wheel port code: ${gunCode}`)
      const machine = new TwoWheelPortMachine({ portNo, now: this.now, gearPower: allGearPower(this.parameters), gearStageRatio: allGearStageRatio(this.parameters) })
      this.ports.set(portNo, machine)
      this.guns.set(gunCode, machine)
    }
  }

  get state(): TwoWheelTcpClientState | 'stopped' { return this.started ? (this.transport.state ?? 'online') : 'stopped' }
  get connected(): boolean { return this.transport.state === 'online' }
  get loggedIn(): boolean { return this.connected }
  get activeGearPower(): readonly number[] { return this.parameters.gearPower.slice(0, TWO_WHEEL_STANDARD_GEAR_COUNT) }
  get lastProtocolError(): Error | undefined { return this.protocolError }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.started) return
    this.started = true
    this.bindTransport()
    try {
      await this.transport.start(signal)
      this.scheduleReport()
      await this.sendAllPortStatus()
    } catch (error) {
      this.started = false
      this.unbindTransport()
      throw error
    }
  }

  async stop(): Promise<void> {
    if (!this.started) return
    this.started = false
    if (this.reportTimer) clearTimeout(this.reportTimer)
    this.reportTimer = undefined
    this.pendingCardStarts.clear()
    this.pendingLocalStarts.clear()
    this.unbindTransport()
    await this.transport.stop()
  }

  async localStart(gunCode: string): Promise<boolean> {
    const machine = this.machine(gunCode)
    if (this.pendingCardStarts.has(machine.portNo)) return false
    const accepted = machine.start({ source: 'local', consumptionType: 4, amountPerKwh: 0 })
    if (!accepted) return false
    this.pendingLocalStarts.add(machine.portNo)
    try {
      await this.sendActive(TwoWheelCommand.LOCAL_START, twoWheelLocalStartCodec.encode(toLocalStart(machine.snapshot())))
    } catch (error) {
      this.pendingLocalStarts.delete(machine.portNo)
      machine.abortStart()
      this.logError(error)
      await this.publishRealtime()
      return false
    }
    await this.publishRealtime()
    return true
  }

  async beginAuthorization(gunCode: string, method: 'card' | 'vin', credential: Buffer | string): Promise<boolean> {
    if (method === 'vin') throw new Error('两轮充电桩不支持 VIN 启动，请使用本地启动或刷卡启动')
    if (!Buffer.isBuffer(credential) || ![4, 8].includes(credential.length)) throw new Error('两轮刷卡凭证必须是 4 或 8 字节')
    const machine = this.machine(gunCode)
    if (this.pendingCardStarts.has(machine.portNo) || machine.snapshot().phase !== 'idle') return false
    const cardNo = credential.readUInt32LE(0)
    const pending = { cardNo, amount: this.parameters.cardFee }
    this.pendingCardStarts.set(machine.portNo, pending)
    try {
      await this.sendActive(TwoWheelCommand.CARD_START, twoWheelCardStartCodec.encode({ portNo: machine.portNo, cardNo, amount: pending.amount, reserved: 0 }))
      await this.sendActive(TwoWheelCommand.CARD_BALANCE, twoWheelCardBalanceCodec.encode({ controlType: 0, cardNo }))
    } catch (error) {
      this.pendingCardStarts.delete(machine.portNo)
      this.logError(error)
      await this.publishRealtime()
      return false
    }
    await this.publishRealtime()
    return true
  }

  async localStop(gunCode: string): Promise<boolean> {
    const machine = this.machine(gunCode)
    const accepted = machine.stop(TWO_WHEEL_STOP_REASON.UNPLUGGED)
    if (!accepted) return false
    await this.sendSettlementIfNeeded(machine)
    await this.publishRealtime()
    return true
  }

  async emergencyStop(gunCode: string): Promise<boolean> {
    const machine = this.machine(gunCode)
    this.pendingCardStarts.delete(machine.portNo)
    const accepted = machine.emergencyStop()
    await this.sendSettlementIfNeeded(machine)
    await this.publishRealtime()
    return accepted
  }

  async resetEmergencyStop(gunCode: string): Promise<boolean> {
    const accepted = this.machine(gunCode).resetEmergencyStop()
    await this.publishRealtime()
    return accepted
  }

  async setFault(gunCode: string, fault: string): Promise<boolean> {
    const machine = this.machine(gunCode)
    this.pendingCardStarts.delete(machine.portNo)
    const kind = normalizeFault(fault)
    const accepted = machine.setFault(kind)
    await this.sendSettlementIfNeeded(machine)
    try {
      await this.sendActive(TwoWheelCommand.FAULT, twoWheelFaultCodec.encode({ portNo: machine.portNo, faultType: faultCode(kind), temperature: 25, voltage: 220 }))
    } catch (error) { this.logError(error) }
    await this.publishRealtime()
    return accepted
  }

  async clearFault(gunCode: string): Promise<boolean> {
    const accepted = this.machine(gunCode).clearFault()
    await this.publishRealtime()
    return accepted
  }

  async setGear(gunCode: string, gear: number): Promise<boolean> {
    const machine = this.machine(gunCode)
    if (!machine.isCharging || !Number.isInteger(gear) || gear < 1 || gear > this.parameters.gearPower.length || gear > TWO_WHEEL_STANDARD_GEAR_COUNT) return false
    const at = this.now()
    const before = machine.snapshot(at)
    if (!machine.setGear(gear, at)) {
      await this.sendSettlementIfNeeded(machine)
      await this.publishRealtime()
      return false
    }
    if (before.gear === gear) return true
    // Platform billing uses measured power, not device-side stage reporting.
    if (this.connected && before.chargeType !== 4) await this.sendStageReport(before, machine.snapshot(at))
    await this.publishRealtime()
    return true
  }

  async takeGun(gunCode: string): Promise<boolean> { throw new Error(`两轮充电桩没有取枪操作（端口 ${gunCode}）`) }
  async returnGun(gunCode: string): Promise<boolean> { throw new Error(`两轮充电桩没有归枪操作（端口 ${gunCode}）`) }
  async plugIn(gunCode: string): Promise<boolean> { throw new Error(`两轮充电桩没有插枪操作（端口 ${gunCode}）`) }
  async unplug(gunCode: string): Promise<boolean> { throw new Error(`两轮充电桩没有拔枪操作（端口 ${gunCode}）`) }

  platformSettingsSnapshot(): Record<string, unknown> {
    return {
      protocolFamily: 'TWO_WHEEL',
      twoWheelParameters: {
        mode: this.parameters.mode,
        volume: this.parameters.volume,
        localCoinMinutes: this.parameters.localCoinMinutes,
        localCardMinutes: this.parameters.localCardMinutes,
        cardFee: this.parameters.cardFee,
        cardRefund: this.parameters.cardRefund,
        gearPower: this.parameters.gearPower.slice(0, TWO_WHEEL_STANDARD_GEAR_COUNT),
        stageRatio: this.parameters.stageRatio.slice(0, TWO_WHEEL_STANDARD_GEAR_COUNT),
        fullStop: this.parameters.fullStop,
        floatPower: this.parameters.floatPower,
        floatSeconds: this.parameters.floatSeconds,
        deductionSeconds: this.parameters.deductionSeconds,
        temperatureProtection: this.parameters.temperatureProtection,
      },
      history: [],
      balances: [...this.cardBalances.entries()].map(([card, balance]) => ({ card: String(card), balanceCents: String(balance) })),
    }
  }

  async manualResendBill(orderId?: string): Promise<boolean> {
    const order = orderId
      ? this.orders.get(orderId)
      : [...this.orders.values()].find((candidate) => candidate.status === 'pending')
    if (!order || order.status !== 'pending') return false
    const settlement = this.ports.get(order.portNo)?.retrySettlement()
    if (!settlement || settlement.orderNo !== order.orderId) return false
    try {
      await this.sendActive(TwoWheelCommand.SETTLEMENT, twoWheelSettlementCodec.encode(toSettlement(settlement)))
      return true
    } catch (error) {
      this.logError(error)
      return false
    }
  }

  listOrders(): readonly TwoWheelOrder[] { return [...this.orders.values()].sort((left, right) => right.createdAt - left.createdAt) }

  snapshot(): TwoWheelRuntimeSnapshot {
    const ports = [...this.ports.values()].map((machine) => this.displaySnapshot(machine))
    return { at: this.now(), ports, guns: ports }
  }

  tick(): void {
    for (const machine of this.ports.values()) {
      machine.advance()
      void this.sendSettlementIfNeeded(machine).catch((error) => this.logError(error))
    }
    void this.publishRealtime()
  }

  private bindTransport(): void {
    this.frameListener = (frame) => { void this.handleFrame(frame as Parameters<typeof this.handleFrame>[0]).catch((error) => this.logError(error)) }
    this.onlineListener = () => { void this.sendAllPortStatus().catch((error) => this.logError(error)) }
    this.transport.on('frame', this.frameListener)
    this.transport.on('online', this.onlineListener)
    this.transport.on('protocolFrame', this.onProtocolFrame as never)
    this.transport.on('protocolError', this.onProtocolError as never)
  }

  private unbindTransport(): void {
    if (this.frameListener) this.transport.off('frame', this.frameListener)
    if (this.onlineListener) this.transport.off('online', this.onlineListener)
    this.transport.off('protocolFrame', this.onProtocolFrame as never)
    this.transport.off('protocolError', this.onProtocolError as never)
    this.frameListener = undefined
    this.onlineListener = undefined
  }

  private readonly onProtocolFrame = (event: TwoWheelProtocolFrameEvent): void => {
    if (!this.options.frameLog) return
    const command = event.command
    const gunId = inferGunId(event) ?? '-'
    void this.options.frameLog.appendFrameEvent({
      timestamp: event.at,
      pileId: this.options.pileCode,
      gunId,
      direction: event.direction === 'rx' ? 'IN' : 'OUT',
      protocolFamily: 'TWO_WHEEL',
      protocolVersion: this.options.protocolVersion ?? 58,
      sequence: null,
      type: command ?? null,
      parseResult: event.error ? 'FRAME_ERROR' : 'OK',
      crc: event.error ? 'INVALID' : 'VALID',
      hex: event.rawHex,
    }).catch((error) => this.logError(error))
  }

  private readonly onProtocolError = (error: unknown): void => {
    this.protocolError = error instanceof Error ? error : new Error(String(error))
    this.logError(this.protocolError)
  }

  private async handleFrame(frame: { readonly command: number; readonly sessionId: Buffer; readonly data: Buffer }): Promise<void> {
    switch (frame.command) {
      case TwoWheelCommand.ALL_PORT_STATUS_REQUEST: {
        const request = twoWheelAllPortStatusRequestCodec.decode(frame.data)
        await this.sendResponse(TwoWheelCommand.ALL_PORT_STATUS, encodeAllPortStatus(this.statusMessage(request.flag !== 0xfe)), frame.sessionId)
        await this.recordStatusResponse(this.ports.keys())
        return
      }
      case TwoWheelCommand.PORT_STATUS_REQUEST: {
        const portNo = twoWheelPortRequestCodec.decode(frame.data).portNo
        await this.sendResponse(TwoWheelCommand.PORT_STATUS, twoWheelPortStatusCodec.encode(toPortStatus(this.machineByPort(portNo).snapshot())), frame.sessionId)
        await this.recordStatusResponse([portNo])
        return
      }
      case TwoWheelCommand.ALL_PORT_STATUS:
        twoWheelAllPortStatusCodec.decode(frame.data)
        return
      case TwoWheelCommand.PORT_STATUS:
        twoWheelPortStatusCodec.decode(frame.data)
        return
      case TwoWheelCommand.LOCAL_START:
        twoWheelLocalStartCodec.decode(frame.data)
        return
      case TwoWheelCommand.CARD_START:
        twoWheelCardStartCodec.decode(frame.data)
        return
      case TwoWheelCommand.CARD_START_FAILURE: await this.handleCardStartFailure(frame); return
      case TwoWheelCommand.REMOTE_START: await this.handleRemoteStart(frame); return
      case TwoWheelCommand.REMOTE_STOP: await this.handleRemoteStop(frame); return
      case TwoWheelCommand.REMOTE_START_RESPONSE:
        twoWheelRemoteStartResponseCodec.decode(frame.data)
        return
      case TwoWheelCommand.REMOTE_STOP_RESPONSE:
        twoWheelRemoteStopResponseCodec.decode(frame.data)
        return
      case TwoWheelCommand.REMOTE_CONTROL: {
        const request = twoWheelRemoteControlCodec.decode(frame.data)
        await this.sendResponse(TwoWheelCommand.REMOTE_CONTROL_RESPONSE, twoWheelRemoteControlResponseCodec.encode({ controlType: request.controlType, result: 0 }), frame.sessionId)
        return
      }
      case TwoWheelCommand.HEARTBEAT_INTERVAL:
        this.transport.setHeartbeatIntervalSeconds?.(twoWheelIntervalCodec.decode(frame.data).intervalSeconds)
        await this.sendResponse(TwoWheelCommand.HEARTBEAT_INTERVAL_RESPONSE, twoWheelIntervalResponseCodec.encode({ result: 0 }), frame.sessionId)
        return
      case TwoWheelCommand.HEARTBEAT_RESPONSE:
        return
      case TwoWheelCommand.TIME_REQUEST:
        twoWheelTimeRequestCodec.decode(frame.data)
        return
      case TwoWheelCommand.TIME_RESPONSE:
        twoWheelTimeResponseCodec.decode(frame.data)
        return
      case TwoWheelCommand.SET_PARAMETERS: {
        let parameters: TwoWheelParameters
        try {
          parameters = twoWheelParametersCodec.decode(frame.data)
        } catch (error) {
          const result = twoWheelParameterErrorCode(error)
          if (result === undefined) throw error
          await this.sendResponse(TwoWheelCommand.SET_PARAMETERS_RESPONSE, twoWheelParametersResponseCodec.encode({ result }), frame.sessionId)
          return
        }
        this.parameters = cloneParameters(parameters)
        for (const machine of this.ports.values()) {
          machine.updateGearPower(allGearPower(this.parameters))
          machine.updateGearStageRatio(allGearStageRatio(this.parameters))
        }
        await this.sendResponse(TwoWheelCommand.SET_PARAMETERS_RESPONSE, twoWheelParametersResponseCodec.encode({ result: 0 }), frame.sessionId)
        await this.options.onRealtimeReported?.(this)
        return
      }
      case TwoWheelCommand.READ_PARAMETERS:
        twoWheelParameterControlCodec.decode(frame.data)
        await this.sendResponse(TwoWheelCommand.READ_PARAMETERS_RESPONSE, twoWheelParameterControlResponseCodec.encode(this.parameters), frame.sessionId)
        return
      case TwoWheelCommand.PLATFORM_PARAMETERS:
        twoWheelPlatformParameterCodec.decode(frame.data)
        return
      case TwoWheelCommand.CARD_BALANCE: {
        twoWheelCardBalanceCodec.decode(frame.data)
        return
      }
      case TwoWheelCommand.CARD_BALANCE_RESPONSE: {
        const response = twoWheelCardBalanceResponseCodec.decode(frame.data)
        this.cardBalances.set(response.cardNo, response.balance)
        const pending = [...this.pendingCardStarts.entries()].find(([, value]) => value.cardNo === response.cardNo)
        if (pending && response.controlType === 1) {
          this.pendingCardStarts.delete(pending[0])
          await this.publishRealtime()
        }
        return
      }
      case TwoWheelCommand.LOCAL_START_RESPONSE:
        this.handleLocalStartResponse(frame)
        return
      case TwoWheelCommand.SETTLEMENT_RESPONSE: {
        const response = twoWheelSettlementResponseCodec.decode(frame.data)
        const order = [...this.orders.values()].find((candidate) => candidate.portNo === response.portNo && candidate.status === 'pending')
        const machine = this.ports.get(response.portNo)
        if (order && machine?.confirmSettlement(order.orderId)) {
          this.orders.set(order.orderId, { ...order, status: 'confirmed' })
          await this.publishRealtime()
        }
        return
      }
      case TwoWheelCommand.FAULT_RESPONSE:
        twoWheelFaultResponseCodec.decode(frame.data)
        return
      case TwoWheelCommand.FAULT:
        twoWheelFaultCodec.decode(frame.data)
        return
      case TwoWheelCommand.STAGE_REPORT:
        twoWheelStageReportCodec.decode(frame.data)
        return
      case TwoWheelCommand.SETTLEMENT:
        twoWheelSettlementCodec.decode(frame.data)
        return
      default:
        throw new Error(`两轮协议暂不支持报文 0x${frame.command.toString(16).padStart(2, '0').toUpperCase()}`)
    }
  }

  private handleLocalStartResponse(frame: { readonly data: Buffer }): void {
    const response = twoWheelLocalStartResponseCodec.decode(frame.data)
    if (!this.pendingLocalStarts.has(response.portNo)) return
    this.pendingLocalStarts.delete(response.portNo)
  }

  private async handleCardStartFailure(frame: { readonly data: Buffer }): Promise<void> {
    const failure = twoWheelCardStartFailureCodec.decode(frame.data)
    const pending = [...this.pendingCardStarts.entries()].find(([, value]) => value.cardNo === failure.cardNo)
    if (!pending) return
    this.pendingCardStarts.delete(pending[0])
    await this.publishRealtime()
  }

  private async handleRemoteStart(frame: { readonly sessionId: Buffer; readonly data: Buffer }): Promise<void> {
    const request = twoWheelRemoteStartCodec.decode(frame.data)
    const machine = this.ports.get(request.portNo)
    const pending = this.pendingCardStarts.get(request.portNo)
    this.pendingCardStarts.delete(request.portNo)
    let result: 0 | 1 | 2 | 3 = 0
    let started = false
    if (!machine) result = 3
    else if (machine.snapshot().phase === 'output-fault' || machine.snapshot().phase === 'lock-fault') result = 1
    else {
      started = machine.start({
        source: pending && pending.cardNo === request.cardNo ? 'card' : 'remote',
        orderNo: request.orderNo,
        chargeType: request.chargeType,
        consumptionType: request.consumptionType,
        durationOrEnergy: request.durationOrEnergy,
        cardNo: request.cardNo,
      })
      if (!started) result = 2
    }
    try {
      await this.sendResponse(TwoWheelCommand.REMOTE_START_RESPONSE, twoWheelRemoteStartResponseCodec.encode({ controlType: result, portNo: request.portNo }), frame.sessionId)
    } catch (error) {
      if (started && machine) machine.abortStart()
      throw error
    }
    if (result === 0) await this.publishRealtime()
  }

  private async handleRemoteStop(frame: { readonly sessionId: Buffer; readonly data: Buffer }): Promise<void> {
    const request = twoWheelRemoteStopCodec.decode(frame.data)
    const machine = this.ports.get(request.portNo)
    let result: 0 | 1 | 4 | 10 = 10
    let stopped = false
    if (!machine) result = 0
    else {
      const status = machine.snapshot()
      if (status.phase === 'output-fault' || status.phase === 'lock-fault') result = 4
      else if (!machine.isCharging) result = 1
      else {
        stopped = machine.stop(TWO_WHEEL_STOP_REASON.REMOTE)
        if (!stopped) result = 1
      }
    }
    await this.sendResponse(TwoWheelCommand.REMOTE_STOP_RESPONSE, twoWheelRemoteStopResponseCodec.encode({ controlType: result, portNo: request.portNo }), frame.sessionId)
    if (stopped && machine) await this.sendSettlementIfNeeded(machine)
    await this.publishRealtime()
  }

  private async sendAllPortStatus(): Promise<void> {
    await this.publishRealtime()
  }

  private async sendSettlementIfNeeded(machine: TwoWheelPortMachine): Promise<void> {
    const settlement = machine.retrySettlement()
    if (!settlement || this.orders.has(settlement.orderNo)) return
    await this.sendSettlementSnapshot(settlement)
  }

  private async sendSettlementSnapshot(settlement: TwoWheelSettlementSnapshot): Promise<void> {
    const order: TwoWheelOrder = {
      orderId: settlement.orderNo,
      status: 'pending',
      portNo: settlement.portNo,
      startTime: settlement.startTime,
      endTime: settlement.endTime,
      chargedEnergy: settlement.chargedEnergy,
      amount: settlement.amount,
      createdAt: this.now(),
    }
    this.orders.set(order.orderId, order)
    try {
      await this.sendActive(TwoWheelCommand.SETTLEMENT, twoWheelSettlementCodec.encode(toSettlement(settlement)))
      await this.eventLog?.appendBusinessEvent({ timestamp: this.now(), kind: 'TWO_WHEEL_SETTLEMENT', pileCode: this.options.pileCode, portNo: settlement.portNo, orderNo: settlement.orderNo })
    } catch (error) {
      this.logError(error)
    }
  }

  private scheduleReport(): void {
    if (!this.started) return
    this.reportTimer = setTimeout(() => {
      this.reportTimer = undefined
      this.tick()
      this.scheduleReport()
    }, this.reportIntervalMs)
    const timer = this.reportTimer as unknown as { unref?: () => void }
    timer.unref?.()
  }

  private async publishRealtime(): Promise<void> {
    await this.options.onRealtimeReported?.(this)
    if (!this.connected) return
    try { await this.sendActive(TwoWheelCommand.ALL_PORT_STATUS, encodeAllPortStatus(this.statusMessage())) } catch (error) { this.logError(error) }
  }

  private async sendStageReport(before: TwoWheelPortSnapshot, after: TwoWheelPortSnapshot): Promise<void> {
    try { await this.sendActive(TwoWheelCommand.STAGE_REPORT, twoWheelStageReportCodec.encode(toStageReport(before, after))) } catch (error) { this.logError(error) }
  }

  private async sendActive(command: number, data: Buffer): Promise<void> { await this.transport.sendActive(command, data) }
  private async sendResponse(command: number, data: Buffer, sessionId: Buffer): Promise<void> { await this.transport.sendResponse(command, data, sessionId) }

  private async recordStatusResponse(portNos: Iterable<number>): Promise<void> {
    const at = new Date(this.now()).toISOString()
    for (const portNo of portNos) this.lastStatusResponseAt.set(portNo, at)
    await this.options.onRealtimeReported?.(this)
  }

  private displaySnapshot(machine: TwoWheelPortMachine): TwoWheelRuntimePortSnapshot {
    const reportedAt = this.lastStatusResponseAt.get(machine.portNo)
    return {
      ...machine.snapshot(),
      gunCode: String(machine.portNo).padStart(2, '0'),
      ...(reportedAt ? { reportedAt } : {}),
    }
  }

  private machine(gunCode: string): TwoWheelPortMachine { const machine = this.guns.get(gunCode as GunCode); if (!machine) throw new Error(`两轮端口不存在: ${gunCode}`); return machine }
  private machineByPort(portNo: number): TwoWheelPortMachine { const machine = this.ports.get(portNo); if (!machine) throw new Error(`两轮端口不存在: ${portNo}`); return machine }
  private logError(error: unknown): void { this.protocolError = error instanceof Error ? error : new Error(String(error)); void this.eventLog?.appendBusinessEvent({ timestamp: this.now(), kind: 'TWO_WHEEL_ERROR', pileCode: this.options.pileCode, message: this.protocolError.message }).catch(() => undefined) }
  private statusMessage(includeTelemetry = true): TwoWheelAllPortStatus {
    const snapshots = [...this.ports.values()].map((machine) => machine.snapshot())
    let overallStatus = 0
    if (snapshots.some((snapshot) => snapshot.faults.includes('temperature'))) overallStatus |= 1
    if (snapshots.some((snapshot) => snapshot.faults.includes('smoke'))) overallStatus |= 2
    if (snapshots.some((snapshot) => snapshot.faults.includes('input-voltage'))) overallStatus |= 4
    return {
      overallStatus,
      inputVoltage: 220,
      temperature: 25,
      portCount: snapshots.length,
      portStates: snapshots.map((snapshot) => snapshot.status),
      chargingPortCount: snapshots.filter((snapshot) => snapshot.phase === 'charging').length,
      ports: includeTelemetry ? snapshots.filter((snapshot) => snapshot.phase === 'charging').map((snapshot) => ({ portNo: snapshot.portNo, remainingMinutes: snapshot.remainingMinutes, remainingSeconds: snapshot.remainingSeconds, elapsedMinutes: snapshot.elapsedMinutes, elapsedSeconds: snapshot.elapsedSeconds, remainingEnergy: snapshot.remainingEnergy, chargedEnergy: snapshot.chargedEnergy, instantaneousPower: snapshot.instantaneousPower })) : [],
    }
  }
}

function toPortStatus(snapshot: TwoWheelPortSnapshot): TwoWheelPortStatus {
  return {
    portNo: snapshot.portNo, status: snapshot.status, orderNo: snapshot.orderNo, startTime: snapshot.startTime,
    remainingMinutes: snapshot.remainingMinutes, remainingSeconds: snapshot.remainingSeconds,
    chargeType: b3ChargeType(snapshot.chargeType), elapsedMinutes: snapshot.elapsedMinutes, elapsedSeconds: snapshot.elapsedSeconds,
    consumptionType: snapshot.consumptionType, remainingEnergy: snapshot.remainingEnergy, chargedEnergy: snapshot.chargedEnergy,
    instantaneousPower: snapshot.instantaneousPower, gear: b3Gear(snapshot.gear), amount: Math.min(0xff, Math.floor(snapshot.amount / 10)), cardNo: snapshot.cardNo,
  }
}

function toLocalStart(snapshot: TwoWheelPortSnapshot) {
  return {
    ...toPortStatus(snapshot),
    chargeType: localChargeType(snapshot.chargeType),
    consumptionType: localConsumptionType(snapshot.consumptionType),
    gear: localGear(snapshot.gear),
  }
}

function toSettlement(snapshot: TwoWheelSettlementSnapshot): TwoWheelSettlement {
  return {
    uploadFlag: 1, portNo: snapshot.portNo, orderNo: snapshot.orderNo, startTime: snapshot.startTime, endTime: snapshot.endTime,
    remainingMinutes: snapshot.remainingMinutes, remainingSeconds: snapshot.remainingSeconds, chargeType: b3ChargeType(snapshot.chargeType),
    elapsedMinutes: snapshot.elapsedMinutes, elapsedSeconds: snapshot.elapsedSeconds, consumptionType: snapshot.consumptionType,
    remainingEnergy: snapshot.remainingEnergy, chargedEnergy: snapshot.chargedEnergy,
    amount: Math.min(0xffff, snapshot.amount), cardNo: snapshot.cardNo, stopReason: snapshot.stopReason,
    gear: localGear(snapshot.gear), endPower: snapshot.endPower,
  }
}

function toStageReport(before: TwoWheelPortSnapshot, after: TwoWheelPortSnapshot) {
  return {
    portNo: after.portNo,
    currentStageMinutes: before.remainingMinutes,
    currentGear: localGear(before.gear),
    nextStageMinutes: after.remainingMinutes,
    nextGear: localGear(after.gear),
    stagePower: after.instantaneousPower,
  }
}

function b3ChargeType(value: number): 0 | 1 | 4 { return value === 0 || value === 1 || value === 4 ? value : 4 }
function localChargeType(value: number): 0 | 1 | 4 { return value === 0 || value === 1 || value === 4 ? value : 0 }
function localConsumptionType(value: number): 0 | 1 | 4 { return value === 0 || value === 1 || value === 4 ? value : 1 }
function b3Gear(value: number): 0 | 1 | 2 | 3 | 4 { return (localGear(value) - 1) as 0 | 1 | 2 | 3 | 4 }
function localGear(value: number): 1 | 2 | 3 | 4 | 5 { return Math.min(5, Math.max(1, value)) as 1 | 2 | 3 | 4 | 5 }

function encodeAllPortStatus(value: TwoWheelAllPortStatus): Buffer { return twoWheelAllPortStatusCodec.encode(value) }

function cloneParameters(value: TwoWheelParameters): TwoWheelParameters { return { ...value, gearPower: [...value.gearPower], stageRatio: [...value.stageRatio], extendedGearPower: [...value.extendedGearPower], extendedStageRatio: [...value.extendedStageRatio] } }

function allGearPower(parameters: TwoWheelParameters): readonly number[] {
  return [...parameters.gearPower, ...parameters.extendedGearPower]
}

function allGearStageRatio(parameters: TwoWheelParameters): readonly number[] {
  return [...parameters.stageRatio, ...parameters.extendedStageRatio.map((ratio) => ratio || 100)]
}

function normalizeFault(value: string): TwoWheelFaultKind {
  if (value === 'module-fault') return 'module'
  if (value === 'temperature') return 'temperature'
  if (value === 'electronic-lock') return 'lock'
  return value === 'smoke' || value === 'input-voltage' || value === 'output' || value === 'lock' ? value : 'device'
}

function faultCode(value: TwoWheelFaultKind): number {
  const codes: Record<TwoWheelFaultKind, number> = { temperature: 0xaa, smoke: 0xbb, 'input-voltage': 0xcc, output: 3, lock: 4, device: 3, module: 3 }
  return codes[value]
}

function inferGunId(event: TwoWheelProtocolFrameEvent): string | undefined {
  if (event.error || event.command === undefined) return undefined
  try {
    const { command, data } = decodeTwoWheelFrame(Buffer.from(event.rawHex, 'hex'))
    const message = twoWheelCodecMap[command]?.decode(data)
    if (message && typeof message === 'object' && 'portNo' in message && typeof message.portNo === 'number') {
      const { portNo } = message
      // Protocol 5.8.5: FF means whole pile in C0/C1 and invalid port in B6.
      if (portNo === 0xff && (
        command === TwoWheelCommand.FAULT ||
        command === TwoWheelCommand.FAULT_RESPONSE ||
        command === TwoWheelCommand.CARD_START
      )) return undefined
      return String(portNo).padStart(2, '0')
    }
  } catch {
    // Keep logging the raw frame even if its payload cannot be decoded.
  }
  return undefined
}
