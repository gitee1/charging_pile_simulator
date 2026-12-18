import { copyBillingModel, type BillingModel } from '../../core/billing/model'
import type {
  BillingModelSetting, GunCode, PileCode, PlatformBalanceUpdate, QrCodeSetting, TimeSetting, WorkSetting,
} from '../../core/protocol/messages'
import { isHttpQrCodeLink, type PlatformGunQrCode, type PlatformQrCodeReceipt } from '../../shared/qr-code'

interface PlatformTimeSync {
  readonly receivedAt: number
  readonly platformTimeMs: number
  readonly offsetMs: number
}

interface PlatformQrCodeSetting extends PlatformQrCodeReceipt {
  readonly prefix: string
}

export interface PlatformSettingsHistoryItem {
  readonly prior: unknown
  readonly next: unknown
  readonly frameType: 0x0a | 0x42 | 0x52 | 0x56 | 0x58 | 0xf0
  readonly receivedAt: number
  readonly rawFrameHex: string
  readonly result: 'applied' | 'failure'
  readonly error?: string
}

export interface PlatformSettingsSnapshot {
  readonly balances: readonly { readonly gunCode: GunCode; readonly physicalCardHex: string; readonly balance: string }[]
  readonly workAllowed: boolean
  readonly powerPercent: number
  readonly platformClockOffsetMs: number
  readonly lastTimeSync?: PlatformTimeSync
  readonly qrCode?: PlatformQrCodeSetting
  readonly billingModel: ReturnType<typeof serializeModel>
  readonly history: readonly PlatformSettingsHistoryItem[]
}

interface Options {
  readonly pileCode: PileCode
  readonly gunCodes: readonly GunCode[]
  readonly billingModel: BillingModel
  readonly historyLimit?: number
}

function serializeModel(model: BillingModel) {
  return {
    modelCode: model.modelCode,
    sharpElectricityRate: String(model.sharpElectricityRate), sharpServiceRate: String(model.sharpServiceRate),
    peakElectricityRate: String(model.peakElectricityRate), peakServiceRate: String(model.peakServiceRate),
    flatElectricityRate: String(model.flatElectricityRate), flatServiceRate: String(model.flatServiceRate),
    valleyElectricityRate: String(model.valleyElectricityRate), valleyServiceRate: String(model.valleyServiceRate),
    lossPercent: model.lossPercent, periods: [...model.periods],
  }
}

function freeze<T>(value: T): Readonly<T> {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) freeze(child)
    Object.freeze(value)
  }
  return value
}

export class PlatformSettingsState {
  private readonly balances = new Map<string, { gunCode: GunCode; physicalCardHex: string; balance: string }>()
  private readonly entries: PlatformSettingsHistoryItem[] = []
  private readonly historyLimit: number
  private workAllowed = true
  private powerPercent = 100
  private lastTimeSync?: PlatformTimeSync
  private qrCode?: PlatformQrCodeSetting
  private billingModel: BillingModel

  constructor(private readonly options: Options) {
    this.historyLimit = options.historyLimit ?? 256
    if (!Number.isSafeInteger(this.historyLimit) || this.historyLimit < 1) throw new RangeError('historyLimit must be positive')
    this.billingModel = copyBillingModel(options.billingModel)
  }

  get effectiveBillingModel(): BillingModel { return copyBillingModel(this.billingModel) }
  get platformClockOffsetMs(): number { return this.lastTimeSync?.offsetMs ?? 0 }

  qrCodeForGun(gunCode: string): PlatformGunQrCode | undefined {
    if (!this.qrCode || !this.options.gunCodes.some((code) => code === gunCode)) return undefined
    const { prefix, qrType, receivedAt } = this.qrCode
    return { link: this.qrLink(prefix, qrType, gunCode), qrType, receivedAt }
  }

  private qrLink(prefix: string, qrType: PlatformQrCodeSetting['qrType'], gunCode: string): string {
    return `${prefix}${this.options.pileCode}${qrType === 1 ? gunCode : ''}`
  }

  applyBalance(value: PlatformBalanceUpdate, receivedAt: number, rawFrame: Buffer): boolean {
    const prior = this.balanceValue(value.gunCode, value.physicalCard)
    if (value.pileCode !== this.options.pileCode) return this.failure(0x42, receivedAt, rawFrame, prior, 'pile identity mismatch')
    if (!this.options.gunCodes.includes(value.gunCode)) return this.failure(0x42, receivedAt, rawFrame, prior, 'gun identity mismatch')
    if (!Buffer.isBuffer(value.physicalCard) || value.physicalCard.length !== 8) return this.failure(0x42, receivedAt, rawFrame, prior, 'physical card invalid')
    if (typeof value.balance !== 'bigint' || value.balance < 0n || value.balance > 0xffff_ffffn)
      return this.failure(0x42, receivedAt, rawFrame, prior, 'balance invalid')
    const next = { gunCode: value.gunCode, physicalCardHex: value.physicalCard.toString('hex'), balance: String(value.balance) }
    this.balances.set(`${value.gunCode}:${next.physicalCardHex}`, next)
    return this.success(0x42, receivedAt, rawFrame, prior, next)
  }

  applyWork(value: WorkSetting, receivedAt: number, rawFrame: Buffer): boolean {
    const prior = { workAllowed: this.workAllowed, powerPercent: this.powerPercent }
    if (value.pileCode !== this.options.pileCode) return this.failure(0x52, receivedAt, rawFrame, prior, 'pile identity mismatch')
    if (![0, 1].includes(value.permission) || value.powerPercent < 30 || value.powerPercent > 100)
      return this.failure(0x52, receivedAt, rawFrame, prior, 'work setting invalid')
    this.workAllowed = value.permission === 1
    this.powerPercent = value.powerPercent
    return this.success(0x52, receivedAt, rawFrame, prior, { workAllowed: this.workAllowed, powerPercent: this.powerPercent })
  }

  applyTime(value: TimeSetting, receivedAt: number, rawFrame: Buffer, offsetMs: number): boolean {
    const prior = this.platformClockOffsetMs
    if (value.pileCode !== this.options.pileCode) return this.failure(0x56, receivedAt, rawFrame, prior, 'pile identity mismatch')
    if (!Number.isSafeInteger(offsetMs)) return this.failure(0x56, receivedAt, rawFrame, prior, 'clock offset invalid')
    this.lastTimeSync = { receivedAt, platformTimeMs: value.time.getTime(), offsetMs }
    return this.success(0x56, receivedAt, rawFrame, prior, offsetMs)
  }

  applyQrCode(value: QrCodeSetting, receivedAt: number, rawFrame: Buffer): boolean {
    const prior = this.qrCode ?? null
    if (value.pileCode !== this.options.pileCode) return this.failure(0xf0, receivedAt, rawFrame, prior, 'pile identity mismatch')
    if (!this.options.gunCodes.every((gunCode) => isHttpQrCodeLink(this.qrLink(value.prefix, value.qrType, gunCode)))) {
      return this.failure(0xf0, receivedAt, rawFrame, prior, 'QR link must be an HTTP/HTTPS URL')
    }
    this.qrCode = { prefix: value.prefix, qrType: value.qrType, receivedAt }
    return this.success(0xf0, receivedAt, rawFrame, prior, this.qrCode)
  }

  applyBillingModel(value: BillingModelSetting, receivedAt: number, rawFrame: Buffer, frameType: 0x0a | 0x58 = 0x58): boolean {
    const prior = serializeModel(this.billingModel)
    if (value.pileCode !== this.options.pileCode) return this.failure(frameType, receivedAt, rawFrame, prior, 'pile identity mismatch')
    try { this.billingModel = copyBillingModel(value) } catch (error) {
      return this.failure(frameType, receivedAt, rawFrame, prior, error instanceof Error ? error.message : String(error))
    }
    return this.success(frameType, receivedAt, rawFrame, prior, serializeModel(this.billingModel))
  }

  recordFailure(frameType: Exclude<PlatformSettingsHistoryItem['frameType'], 0x0a>, receivedAt: number, rawFrame: Buffer, error: unknown): void {
    this.failure(frameType, receivedAt, rawFrame, this.effectiveValue(frameType), error instanceof Error ? error.message : String(error))
  }

  snapshot(): PlatformSettingsSnapshot {
    return freeze(structuredClone({
      balances: [...this.balances.values()], workAllowed: this.workAllowed, powerPercent: this.powerPercent,
      platformClockOffsetMs: this.platformClockOffsetMs,
      ...(this.lastTimeSync ? { lastTimeSync: this.lastTimeSync } : {}),
      ...(this.qrCode ? { qrCode: this.qrCode } : {}),
      billingModel: serializeModel(this.billingModel), history: this.entries,
    })) as PlatformSettingsSnapshot
  }

  private balanceValue(gunCode: GunCode, card: Buffer): unknown { return this.balances.get(`${gunCode}:${card.toString('hex')}`) ?? null }
  private effectiveValue(frameType: PlatformSettingsHistoryItem['frameType']): unknown {
    if (frameType === 0x42) return [...this.balances.values()].map((value) => ({ ...value }))
    if (frameType === 0x52) return { workAllowed: this.workAllowed, powerPercent: this.powerPercent }
    if (frameType === 0x56) return this.platformClockOffsetMs
    if (frameType === 0xf0) return this.qrCode ?? null
    return serializeModel(this.billingModel)
  }
  private success(type: PlatformSettingsHistoryItem['frameType'], at: number, raw: Buffer, prior: unknown, next: unknown): true {
    this.append({ prior, next, frameType: type, receivedAt: at, rawFrameHex: raw.toString('hex'), result: 'applied' }); return true
  }
  private failure(type: PlatformSettingsHistoryItem['frameType'], at: number, raw: Buffer, prior: unknown, error: string): false {
    this.append({ prior, next: prior, frameType: type, receivedAt: at, rawFrameHex: raw.toString('hex'), result: 'failure', error }); return false
  }
  private append(entry: PlatformSettingsHistoryItem): void {
    this.entries.push(structuredClone(entry)); if (this.entries.length > this.historyLimit) this.entries.splice(0, this.entries.length - this.historyLimit)
  }
}
