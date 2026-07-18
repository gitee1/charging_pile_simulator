import { z } from 'zod'

export type FieldControl = 'text' | 'number' | 'decimal' | 'select' | 'number-list'
export interface PileFieldDescriptor<K extends string = PileFieldKey> {
  readonly key: K
  readonly label: string
  readonly control: FieldControl
  readonly defaultValue?: unknown
  readonly range?: readonly [number, number]
  readonly options?: readonly string[]
  readonly fractionDigits?: number
  readonly defaultByPileType?: Readonly<Record<'AC' | 'DC', string>>
}

const integer = (min: number, max: number, fallback: number) => z.number().int().min(min).max(max).default(() => fallback)
const enumeration = <T extends readonly [string, ...string[]]>(values: T, fallback: T[number]) => z.enum(values).default(() => fallback)
const ipv4 = (value: string) => { const parts = value.split('.'); return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255 && String(Number(part)) === part) }
const validHost = (host: string) => {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return ipv4(host)
  if (host.includes(':') && /^[0-9a-f:]+$/i.test(host)) return true
  const value = host.endsWith('.') ? host.slice(0, -1) : host
  return value.length > 0 && value.length <= 253 && value.split('.').every((part) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part))
}

export const pileInputSchema = z.object({
  pileCode: z.string().regex(/^\d{14}$/),
  pileType: enumeration(['AC', 'DC'], 'DC'),
  ratedPowerKw: z.string().max(16).regex(/^\d{1,12}(?:\.\d{1,3})?$/).refine((value) => /[1-9]/.test(value), '额定功率必须大于 0'),
  gunCount: integer(1, 8, 2),
  protocolVersion: integer(10, 99, 16),
  programVersion: z.string().min(1).refine((value) => value.length <= 8 && /^[\x20-\x7e]+$/.test(value), '必须是 1 到 8 字节可打印 ASCII').default(() => 'V1.0'),
  networkType: enumeration(['SIM', 'LAN', 'WAN', 'OTHER'], 'SIM'),
  simNumber: z.string().regex(/^\d{0,20}$/).default(() => ''),
  carrier: enumeration(['MOBILE', 'TELECOM', 'UNICOM', 'OTHER'], 'OTHER'),
  host: z.string().refine(validHost, '必须是有效 IPv4、IPv6 或 DNS 主机名').default(() => '127.0.0.1'),
  port: integer(1, 65535, 9000),
  loginTimeout: integer(1, 60, 10),
  authTimeout: integer(1, 120, 30),
  heartbeatInterval: integer(1, 300, 10),
  idleRealtimeInterval: integer(1, 3600, 300),
  chargingRealtimeInterval: integer(1, 300, 15),
  bmsInterval: integer(1, 300, 15),
  reconnectDelays: z.array(z.number().int().min(1).max(300)).min(1).max(10).default(() => [1, 2, 5, 10, 30]),
  disconnectPolicy: enumeration(['CONTINUE_LOCAL_CHARGING', 'STOP_IMMEDIATELY'], 'CONTINUE_LOCAL_CHARGING'),
  unpluggedStartPolicy: enumeration(['V16_WAIT_60_SECONDS', 'STRICT_IMMEDIATE_FAILURE'], 'V16_WAIT_60_SECONDS'),
  billRetryPolicy: enumeration(['THIRTY_SECOND_THREE_RETRIES', 'FIVE_MINUTE_ONCE', 'COMBINED_COMPATIBLE'], 'THIRTY_SECOND_THREE_RETRIES'),
  defaultScenarioId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/).default(() => 'normal'),
  nonstandardTest: z.boolean().optional(),
}).strict()

export type PileInput = z.input<typeof pileInputSchema>
export type PileFieldKey = Exclude<keyof PileInput, 'nonstandardTest'>
type DescriptorInput = Omit<PileFieldDescriptor, 'key'> & { key: PileFieldKey }
const descriptor = (value: DescriptorInput) => Object.freeze({ ...value, ...(value.options ? { options: Object.freeze([...value.options]) } : {}), ...(value.range ? { range: Object.freeze([...value.range]) as readonly [number, number] } : {}) })

export const PILE_FIELD_DESCRIPTORS = Object.freeze([
  descriptor({ key: 'pileCode', label: '桩号', control: 'text' }),
  descriptor({ key: 'pileType', label: '桩类型', control: 'select', options: ['AC', 'DC'], defaultValue: 'DC' }),
  descriptor({ key: 'ratedPowerKw', label: '额定功率(kW)', control: 'decimal', fractionDigits: 3, defaultByPileType: Object.freeze({ AC: '7', DC: '120' }) }),
  descriptor({ key: 'gunCount', label: '枪数量', control: 'number', range: [1, 8], defaultValue: 2 }),
  descriptor({ key: 'protocolVersion', label: '协议版本', control: 'number', range: [10, 99], defaultValue: 16 }),
  descriptor({ key: 'programVersion', label: '程序版本', control: 'text', range: [1, 8], defaultValue: 'V1.0' }),
  descriptor({ key: 'networkType', label: '网络类型', control: 'select', options: ['SIM', 'LAN', 'WAN', 'OTHER'], defaultValue: 'SIM' }),
  descriptor({ key: 'simNumber', label: 'SIM卡号', control: 'text', range: [0, 20], defaultValue: '' }),
  descriptor({ key: 'carrier', label: '运营商', control: 'select', options: ['MOBILE', 'TELECOM', 'UNICOM', 'OTHER'], defaultValue: 'OTHER' }),
  descriptor({ key: 'host', label: '平台主机', control: 'text', defaultValue: '127.0.0.1' }),
  descriptor({ key: 'port', label: '平台端口', control: 'number', range: [1, 65535], defaultValue: 9000 }),
  descriptor({ key: 'loginTimeout', label: '登录应答超时', control: 'number', range: [1, 60], defaultValue: 10 }),
  descriptor({ key: 'authTimeout', label: '鉴权应答超时', control: 'number', range: [1, 120], defaultValue: 30 }),
  descriptor({ key: 'heartbeatInterval', label: '心跳周期', control: 'number', range: [1, 300], defaultValue: 10 }),
  descriptor({ key: 'idleRealtimeInterval', label: '空闲实时数据周期', control: 'number', range: [1, 3600], defaultValue: 300 }),
  descriptor({ key: 'chargingRealtimeInterval', label: '充电实时数据周期', control: 'number', range: [1, 300], defaultValue: 15 }),
  descriptor({ key: 'bmsInterval', label: 'BMS数据周期', control: 'number', range: [1, 300], defaultValue: 15 }),
  descriptor({ key: 'reconnectDelays', label: '重连退避', control: 'number-list', range: [1, 300], defaultValue: Object.freeze([1, 2, 5, 10, 30]) }),
  descriptor({ key: 'disconnectPolicy', label: '充电断网策略', control: 'select', options: ['CONTINUE_LOCAL_CHARGING', 'STOP_IMMEDIATELY'], defaultValue: 'CONTINUE_LOCAL_CHARGING' }),
  descriptor({ key: 'unpluggedStartPolicy', label: '未插枪启动策略', control: 'select', options: ['V16_WAIT_60_SECONDS', 'STRICT_IMMEDIATE_FAILURE'], defaultValue: 'V16_WAIT_60_SECONDS' }),
  descriptor({ key: 'billRetryPolicy', label: '账单重试策略', control: 'select', options: ['THIRTY_SECOND_THREE_RETRIES', 'FIVE_MINUTE_ONCE', 'COMBINED_COMPATIBLE'], defaultValue: 'THIRTY_SECOND_THREE_RETRIES' }),
  descriptor({ key: 'defaultScenarioId', label: '默认充电场景', control: 'text', defaultValue: 'normal' }),
]) satisfies readonly PileFieldDescriptor[]

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested)
    Object.freeze(value)
  }
  return value
}
const defaults = () => Object.fromEntries(PILE_FIELD_DESCRIPTORS.flatMap((field) => field.defaultValue === undefined ? [] : [[field.key, Array.isArray(field.defaultValue) ? Object.freeze([...field.defaultValue]) : field.defaultValue]]))
export type PileBaseDefaults = Readonly<Omit<PileInput, 'pileCode' | 'ratedPowerKw' | 'nonstandardTest'>>
export const PILE_DEFAULTS = deepFreeze(defaults()) as PileBaseDefaults
export function createDefaultPileConfig(pileType: 'AC' | 'DC'): Readonly<Omit<PileInput, 'pileCode'>> {
  return deepFreeze({ ...defaults(), pileType, ratedPowerKw: pileType === 'AC' ? '7' : '120' }) as Readonly<Omit<PileInput, 'pileCode'>>
}

export const pileConfigSchema = pileInputSchema.transform((pile) => ({ ...pile, reconnectDelays: [...pile.reconnectDelays], nonstandardTest: pile.heartbeatInterval !== 10 || pile.idleRealtimeInterval !== 300 || pile.chargingRealtimeInterval !== 15 || pile.bmsInterval !== 15 }))
export const pileListSchema = z.array(pileConfigSchema).max(1000).superRefine((piles, context) => { const seen = new Set<string>(); piles.forEach((pile, index) => { if (seen.has(pile.pileCode)) context.addIssue({ code: 'custom', path: [index, 'pileCode'], message: '桩号重复' }); seen.add(pile.pileCode) }) })
export type PileConfig = z.output<typeof pileConfigSchema>
