import type { TwoWheelPortState } from '../protocol/two-wheel-messages'

export type TwoWheelPortPhase = 'idle' | 'authorizing' | 'charging' | 'settlement-pending' | 'output-fault' | 'lock-fault' | 'no-port'
export type TwoWheelStartSource = 'local' | 'card' | 'remote'
export type TwoWheelFaultKind = 'device' | 'module' | 'temperature' | 'smoke' | 'input-voltage' | 'output' | 'lock'

export interface TwoWheelStartOptions {
  readonly source: TwoWheelStartSource
  readonly orderNo?: string
  readonly chargeType?: number
  readonly consumptionType?: number
  readonly durationOrEnergy?: number
  readonly cardNo?: number
  readonly amountPerKwh?: number
}

export interface TwoWheelPortSnapshot {
  readonly portNo: number
  readonly status: TwoWheelPortState
  readonly phase: TwoWheelPortPhase
  readonly orderNo: string
  readonly startTime: string
  readonly endTime?: string
  readonly remainingMinutes: number
  readonly remainingSeconds: number
  readonly chargeType: number
  readonly elapsedMinutes: number
  readonly elapsedSeconds: number
  readonly consumptionType: number
  readonly remainingEnergy: number
  readonly chargedEnergy: number
  readonly instantaneousPower: number
  readonly gear: number
  readonly amount: number
  readonly cardNo: number
  readonly startSource?: TwoWheelStartSource
  readonly stopReason: number
  readonly emergencyStopped: boolean
  readonly faults: readonly TwoWheelFaultKind[]
}

export interface TwoWheelSettlementSnapshot extends TwoWheelPortSnapshot {
  readonly endTime: string
  readonly endPower: number
}

export interface TwoWheelPortMachineOptions {
  readonly portNo: number
  readonly now?: () => number
  readonly gearPower?: readonly number[]
  readonly gearStageRatio?: readonly number[]
  readonly defaultDurationSeconds?: number
  readonly amountPerKwh?: number
}

export const TWO_WHEEL_STOP_REASON = Object.freeze({
  TIME_COMPLETE: 0,
  UNPLUGGED: 1,
  FULL_STOP: 2,
  FAULT: 3,
  REMOTE: 7,
  HIGH_TEMPERATURE: 9,
  ENERGY_COMPLETE: 10,
})

const ZERO_TIME = '000000000000'
const ZERO_ORDER = '0000000000000000'
const DEFAULT_GEAR_POWER = [1000, 2000, 3000, 4000, 5000]
const DEFAULT_GEAR_STAGE_RATIO_PERCENT = 100
const DEFAULT_DURATION_SECONDS = 60 * 60
const POWER_MILLISECONDS_PER_WH = 36_000_000 // Protocol power is in tenths of a watt.
const MAX_PORT_NO = 0xff
let orderSequence = 0

export class TwoWheelPortMachine {
  private readonly now: () => number
  private gearPower: readonly number[]
  private gearStageRatio: readonly number[]
  private readonly defaultDurationSeconds: number
  private readonly amountPerKwh: number
  private phase: TwoWheelPortPhase = 'idle'
  private emergencyStopped = false
  private faults: TwoWheelFaultKind[] = []
  private session?: {
    source: TwoWheelStartSource
    orderNo: string
    startedAt: number
    gear: number
    powerSince: number
    accumulatedPowerTime: number
    startTime: string
    chargeType: number
    consumptionType: number
    cardNo: number
    amountPerKwh: number
    baseTimeRemainingMilliseconds?: number
    baseTimeSince: number
    stageRatioPercent: number
    energyTarget?: number
    amountTarget?: number
  }
  private settlement?: TwoWheelSettlementSnapshot

  constructor(readonly options: TwoWheelPortMachineOptions) {
    if (!Number.isInteger(options.portNo) || options.portNo < 1 || options.portNo > MAX_PORT_NO)
      throw new RangeError('Two-wheel port number must be from 1 to 255')
    this.now = options.now ?? Date.now
    this.gearPower = [...options.gearPower ?? DEFAULT_GEAR_POWER]
    this.gearStageRatio = [...options.gearStageRatio ?? this.gearPower.map(() => DEFAULT_GEAR_STAGE_RATIO_PERCENT)]
    if (this.gearPower.length < 1 || this.gearPower.some((value) => !Number.isInteger(value) || value < 0 || value > 0xffff))
      throw new RangeError('Two-wheel gear power must contain unsigned 16-bit values')
    if (this.gearStageRatio.length !== this.gearPower.length || this.gearStageRatio.some((value) => !Number.isInteger(value) || value < 1 || value > 100))
      throw new RangeError('Two-wheel gear time ratios must be integers from 1 to 100 for each gear')
    this.defaultDurationSeconds = options.defaultDurationSeconds ?? DEFAULT_DURATION_SECONDS
    this.amountPerKwh = options.amountPerKwh ?? 1
    if (!Number.isSafeInteger(this.defaultDurationSeconds) || this.defaultDurationSeconds < 1)
      throw new RangeError('Two-wheel default duration must be a positive safe integer')
    if (!Number.isFinite(this.amountPerKwh) || this.amountPerKwh < 0)
      throw new RangeError('Two-wheel amount rate must be non-negative')
  }

  get portNo(): number { return this.options.portNo }

  get isCharging(): boolean { return this.phase === 'charging' }

  get isSettling(): boolean { return this.settlement !== undefined }

  start(options: TwoWheelStartOptions): boolean {
    this.advance()
    if (this.phase !== 'idle' || this.settlement || this.emergencyStopped || this.faults.length > 0) return false
    const chargeType = options.chargeType ?? 0
    const consumptionType = options.consumptionType ?? 1
    const durationOrEnergy = options.durationOrEnergy ?? 0
    const amountPerKwh = options.amountPerKwh ?? this.amountPerKwh
    if (!Number.isFinite(amountPerKwh) || amountPerKwh < 0) return false
    const durationSeconds = chargeType === 0
      ? (durationOrEnergy > 0 ? durationOrEnergy * 60 : this.defaultDurationSeconds)
      : undefined
    const energyTarget = (chargeType === 1 || chargeType === 3) && durationOrEnergy > 0 ? durationOrEnergy : undefined
    const amountTarget = chargeType === 2 && durationOrEnergy > 0 ? durationOrEnergy : undefined
    const startedAt = this.now()
    this.session = {
      source: options.source,
      orderNo: options.orderNo && /^\d{16}$/.test(options.orderNo) ? options.orderNo : createOrderNo(startedAt, this.portNo),
      startedAt,
      gear: 1,
      powerSince: startedAt,
      accumulatedPowerTime: 0,
      baseTimeSince: startedAt,
      stageRatioPercent: this.gearStageRatio[0] ?? 100,
      startTime: formatProtocolTime(startedAt),
      chargeType,
      consumptionType,
      cardNo: options.cardNo ?? 0,
      amountPerKwh,
      ...(durationSeconds === undefined ? {} : { baseTimeRemainingMilliseconds: durationSeconds * 1000 }),
      ...(energyTarget === undefined ? {} : { energyTarget }),
      ...(amountTarget === undefined ? {} : { amountTarget }),
    }
    this.phase = 'charging'
    this.settlement = undefined
    return true
  }

  stop(stopReason = 1): boolean {
    this.advance()
    if (!this.session || this.phase !== 'charging') return false
    this.finish(stopReason)
    return true
  }

  emergencyStop(): boolean {
    this.emergencyStopped = true
    if (this.session && this.phase === 'charging') this.finish(TWO_WHEEL_STOP_REASON.FAULT)
    return true
  }

  resetEmergencyStop(): boolean {
    if (!this.emergencyStopped) return false
    this.emergencyStopped = false
    if (this.faults.length === 0 && this.phase !== 'no-port') this.phase = 'idle'
    return true
  }

  setFault(fault: TwoWheelFaultKind): boolean {
    if (!this.faults.includes(fault)) this.faults.push(fault)
    if (this.session && this.phase === 'charging') this.finish(fault === 'temperature' ? TWO_WHEEL_STOP_REASON.HIGH_TEMPERATURE : TWO_WHEEL_STOP_REASON.FAULT)
    this.phase = fault === 'lock' ? 'lock-fault' : 'output-fault'
    return true
  }

  clearFault(): boolean {
    if (this.faults.length === 0) return false
    this.faults = []
    if (!this.emergencyStopped && !this.settlement) this.phase = 'idle'
    return true
  }

  setGear(gear: number, at = this.now()): boolean {
    if (!Number.isInteger(gear) || gear < 1 || gear > this.gearPower.length) return false
    this.advance(at)
    if (!this.session || !this.isCharging) return false
    if (gear !== this.session.gear) {
      this.accrueTimedDuration(at)
      this.accrueEnergy(at)
      this.session.gear = gear
      this.session.stageRatioPercent = this.gearStageRatio[gear - 1] ?? 100
    }
    return true
  }

  updateGearPower(gearPower: readonly number[]): void {
    if (gearPower.length < 1 || gearPower.some((value) => !Number.isInteger(value) || value < 0 || value > 0xffff))
      throw new RangeError('Two-wheel gear power must contain unsigned 16-bit values')
    this.accrueEnergy(this.now())
    this.gearPower = [...gearPower]
    if (this.session) this.session.gear = Math.min(this.session.gear, this.gearPower.length)
  }

  updateGearStageRatio(gearStageRatio: readonly number[]): void {
    if (gearStageRatio.length !== this.gearPower.length || gearStageRatio.some((value) => !Number.isInteger(value) || value < 1 || value > 100))
      throw new RangeError('Two-wheel gear time ratios must be integers from 1 to 100 for each gear')
    const at = this.now()
    this.advance(at)
    if (this.session && this.phase === 'charging') {
      this.accrueTimedDuration(at)
      this.session.stageRatioPercent = gearStageRatio[this.session.gear - 1] ?? 100
    }
    this.gearStageRatio = [...gearStageRatio]
  }

  abortStart(): void {
    this.session = undefined
    if (this.faults.length === 0 && !this.emergencyStopped && this.phase === 'charging') this.phase = 'idle'
  }

  advance(at = this.now()): void {
    if (!this.session || this.phase !== 'charging') return
    const snapshot = this.snapshot(at)
    if (this.reachedTarget(snapshot, at)) this.finish(this.completionStopReason(), at)
  }

  snapshot(at = this.now()): TwoWheelPortSnapshot {
    const session = this.session
    if (!session || this.phase !== 'charging') {
      if (this.settlement) {
        return {
          ...this.settlement,
          phase: this.phase === 'output-fault' ? 'output-fault' : this.phase === 'lock-fault' ? 'lock-fault' : 'settlement-pending',
          status: this.phase === 'output-fault' ? 3 : this.phase === 'lock-fault' ? 4 : 0,
          emergencyStopped: this.emergencyStopped,
          faults: [...this.faults],
        }
      }
      return {
        portNo: this.portNo,
        status: this.phase === 'output-fault' ? 3 : this.phase === 'lock-fault' ? 4 : this.phase === 'no-port' ? 0xff : 0,
        phase: this.phase,
        orderNo: ZERO_ORDER,
        startTime: ZERO_TIME,
        remainingMinutes: 0,
        remainingSeconds: 0,
        chargeType: 0,
        elapsedMinutes: 0,
        elapsedSeconds: 0,
        consumptionType: 0,
        remainingEnergy: 0,
        chargedEnergy: 0,
        instantaneousPower: 0,
        gear: 1,
        amount: 0,
        cardNo: 0,
        stopReason: 0,
        emergencyStopped: this.emergencyStopped,
        faults: [...this.faults],
      }
    }
    const elapsedSeconds = Math.max(0, Math.floor((at - session.startedAt) / 1000))
    const power = this.gearPower[session.gear - 1] ?? 0
    const chargedEnergy = Math.min(0xffff, Math.floor(this.powerTimeAt(at) / POWER_MILLISECONDS_PER_WH))
    const remainingSeconds = session.baseTimeRemainingMilliseconds === undefined
      ? 0
      : Math.max(0, Math.floor(this.baseTimeRemainingAt(at) * session.stageRatioPercent / 100 / 1000))
    const remainingEnergy = session.energyTarget === undefined
      ? 0
      : Math.max(0, session.energyTarget - chargedEnergy)
    const amount = Math.min(0xffff, Math.floor(chargedEnergy * session.amountPerKwh / 10))
    return {
      portNo: this.portNo,
      status: 1,
      phase: 'charging',
      orderNo: session.orderNo,
      startTime: session.startTime,
      remainingMinutes: Math.floor(remainingSeconds / 60),
      remainingSeconds: remainingSeconds % 60,
      chargeType: session.chargeType,
      elapsedMinutes: Math.floor(elapsedSeconds / 60),
      elapsedSeconds: elapsedSeconds % 60,
      consumptionType: session.consumptionType,
      remainingEnergy,
      chargedEnergy,
      instantaneousPower: power,
      gear: session.gear,
      amount,
      cardNo: session.cardNo,
      startSource: session.source,
      stopReason: 0,
      emergencyStopped: this.emergencyStopped,
      faults: [...this.faults],
    }
  }

  private powerTimeAt(at: number): number {
    const session = this.session
    if (!session) return 0
    return session.accumulatedPowerTime + (this.gearPower[session.gear - 1] ?? 0) * Math.max(0, at - session.powerSince)
  }

  private baseTimeRemainingAt(at: number): number {
    const session = this.session
    if (!session || session.baseTimeRemainingMilliseconds === undefined) return 0
    const elapsedMilliseconds = Math.max(0, at - session.baseTimeSince)
    return Math.max(0, session.baseTimeRemainingMilliseconds - elapsedMilliseconds * 100 / session.stageRatioPercent)
  }

  private accrueTimedDuration(at: number): void {
    const session = this.session
    if (!session || session.baseTimeRemainingMilliseconds === undefined || at <= session.baseTimeSince) return
    session.baseTimeRemainingMilliseconds = this.baseTimeRemainingAt(at)
    session.baseTimeSince = at
  }

  private accrueEnergy(at: number): void {
    const session = this.session
    if (!session || at <= session.powerSince) return
    session.accumulatedPowerTime = this.powerTimeAt(at)
    session.powerSince = at
  }

  drainSettlement(): TwoWheelSettlementSnapshot | undefined {
    return this.settlement
  }

  lastSettlement(): TwoWheelSettlementSnapshot | undefined { return this.settlement }

  retrySettlement(): TwoWheelSettlementSnapshot | undefined { return this.settlement }

  confirmSettlement(orderNo?: string): boolean {
    if (!this.settlement || (orderNo !== undefined && this.settlement.orderNo !== orderNo)) return false
    this.settlement = undefined
    if (!this.emergencyStopped) this.phase = this.faults.length > 0 ? (this.faults.includes('lock') ? 'lock-fault' : 'output-fault') : 'idle'
    return true
  }

  private reachedTarget(snapshot: TwoWheelPortSnapshot, at: number): boolean {
    const session = this.session
    if (!session) return false
    if (session.energyTarget !== undefined) return snapshot.chargedEnergy >= session.energyTarget
    if (session.amountTarget !== undefined) return snapshot.amount >= session.amountTarget
    if (session.chargeType !== 0) return false
    return this.baseTimeRemainingAt(at) <= 0
  }

  private completionStopReason(): number {
    const session = this.session
    if (!session) return TWO_WHEEL_STOP_REASON.TIME_COMPLETE
    if (session.chargeType === 1) return TWO_WHEEL_STOP_REASON.ENERGY_COMPLETE
    if (session.chargeType === 3) return TWO_WHEEL_STOP_REASON.FULL_STOP
    return TWO_WHEEL_STOP_REASON.TIME_COMPLETE
  }

  private finish(stopReason: number, at = this.now()): void {
    this.accrueTimedDuration(at)
    const snapshot = this.snapshot(at)
    const baseRemainingSeconds = snapshot.chargeType === 0
      ? Math.ceil((this.session?.baseTimeRemainingMilliseconds ?? 0) / 1000)
      : 0
    const endTime = formatProtocolTime(at)
    this.settlement = {
      ...snapshot,
      // BB reports un-discounted base time; B1/B3 show the live countdown.
      remainingMinutes: Math.floor(baseRemainingSeconds / 60),
      remainingSeconds: baseRemainingSeconds % 60,
      phase: 'settlement-pending',
      status: 0,
      endTime,
      stopReason,
      endPower: snapshot.instantaneousPower,
    }
    this.session = undefined
    if (this.faults.length === 0) this.phase = 'settlement-pending'
  }
}

function formatProtocolTime(timestamp: number): string {
  const date = new Date(timestamp)
  const parts = [date.getFullYear() % 100, date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()]
  return parts.map((part) => String(part).padStart(2, '0')).join('')
}

function createOrderNo(timestamp: number, portNo: number): string {
  orderSequence = (orderSequence + 1) % 10_000
  const prefix = formatProtocolTime(timestamp)
  return `${prefix.slice(0, 12)}${String((portNo * 1000 + orderSequence) % 10_000).padStart(4, '0')}`
}
