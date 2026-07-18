export type FieldControl = 'text' | 'number' | 'decimal' | 'select' | 'number-list'
export interface PileInput {
  pileCode: string; pileType?: 'AC' | 'DC'; ratedPowerKw: string; gunCount?: number; protocolVersion?: number; programVersion?: string
  networkType?: 'SIM' | 'LAN' | 'WAN' | 'OTHER'; simNumber?: string; carrier?: 'MOBILE' | 'TELECOM' | 'UNICOM' | 'OTHER'
  host?: string; port?: number; loginTimeout?: number; authTimeout?: number; heartbeatInterval?: number; idleRealtimeInterval?: number
  chargingRealtimeInterval?: number; bmsInterval?: number; reconnectDelays?: number[]
  disconnectPolicy?: 'CONTINUE_LOCAL_CHARGING' | 'STOP_IMMEDIATELY'; unpluggedStartPolicy?: 'V16_WAIT_60_SECONDS' | 'STRICT_IMMEDIATE_FAILURE'
  billRetryPolicy?: 'THIRTY_SECOND_THREE_RETRIES' | 'FIVE_MINUTE_ONCE' | 'COMBINED_COMPATIBLE'; defaultScenarioId?: string; nonstandardTest?: boolean
}
export type PileFieldKey = Exclude<keyof PileInput, 'nonstandardTest'>
export interface PileFieldDescriptor { readonly key: PileFieldKey; readonly label: string; readonly control: FieldControl; readonly defaultValue?: unknown; readonly range?: readonly [number, number]; readonly options?: readonly string[]; readonly fractionDigits?: number; readonly defaultByPileType?: Readonly<Record<'AC' | 'DC', string>> }

const freeze = <T>(value: T): T => { if (value && typeof value === 'object') { for (const nested of Object.values(value)) freeze(nested); Object.freeze(value) }; return value }
const field = (value: PileFieldDescriptor): PileFieldDescriptor => freeze({ ...value, ...(value.options ? { options: [...value.options] } : {}), ...(value.range ? { range: [...value.range] as [number, number] } : {}) })
export const PILE_FIELD_DESCRIPTORS = Object.freeze([
  field({ key: 'pileCode', label: '桩号', control: 'text' }), field({ key: 'pileType', label: '桩类型', control: 'select', options: ['AC', 'DC'], defaultValue: 'DC' }),
  field({ key: 'ratedPowerKw', label: '额定功率(kW)', control: 'decimal', fractionDigits: 3, defaultByPileType: { AC: '7', DC: '120' } }), field({ key: 'gunCount', label: '枪数量', control: 'number', range: [1, 8], defaultValue: 2 }),
  field({ key: 'protocolVersion', label: '协议版本', control: 'number', range: [10, 99], defaultValue: 16 }), field({ key: 'programVersion', label: '程序版本', control: 'text', range: [1, 8], defaultValue: 'V1.0' }),
  field({ key: 'networkType', label: '网络类型', control: 'select', options: ['SIM', 'LAN', 'WAN', 'OTHER'], defaultValue: 'SIM' }), field({ key: 'simNumber', label: 'SIM卡号', control: 'text', range: [0, 20], defaultValue: '' }),
  field({ key: 'carrier', label: '运营商', control: 'select', options: ['MOBILE', 'TELECOM', 'UNICOM', 'OTHER'], defaultValue: 'OTHER' }), field({ key: 'host', label: '平台主机', control: 'text', defaultValue: '127.0.0.1' }),
  field({ key: 'port', label: '平台端口', control: 'number', range: [1, 65535], defaultValue: 9000 }), field({ key: 'loginTimeout', label: '登录应答超时', control: 'number', range: [1, 60], defaultValue: 10 }),
  field({ key: 'authTimeout', label: '鉴权应答超时', control: 'number', range: [1, 120], defaultValue: 30 }), field({ key: 'heartbeatInterval', label: '心跳周期', control: 'number', range: [1, 300], defaultValue: 10 }),
  field({ key: 'idleRealtimeInterval', label: '空闲实时数据周期', control: 'number', range: [1, 3600], defaultValue: 300 }), field({ key: 'chargingRealtimeInterval', label: '充电实时数据周期', control: 'number', range: [1, 300], defaultValue: 15 }),
  field({ key: 'bmsInterval', label: 'BMS数据周期', control: 'number', range: [1, 300], defaultValue: 15 }), field({ key: 'reconnectDelays', label: '重连退避', control: 'number-list', range: [1, 300], defaultValue: [1, 2, 5, 10, 30] }),
  field({ key: 'disconnectPolicy', label: '充电断网策略', control: 'select', options: ['CONTINUE_LOCAL_CHARGING', 'STOP_IMMEDIATELY'], defaultValue: 'CONTINUE_LOCAL_CHARGING' }), field({ key: 'unpluggedStartPolicy', label: '未插枪启动策略', control: 'select', options: ['V16_WAIT_60_SECONDS', 'STRICT_IMMEDIATE_FAILURE'], defaultValue: 'V16_WAIT_60_SECONDS' }),
  field({ key: 'billRetryPolicy', label: '账单重试策略', control: 'select', options: ['THIRTY_SECOND_THREE_RETRIES', 'FIVE_MINUTE_ONCE', 'COMBINED_COMPATIBLE'], defaultValue: 'THIRTY_SECOND_THREE_RETRIES' }), field({ key: 'defaultScenarioId', label: '默认充电场景', control: 'text', defaultValue: 'normal' }),
]) satisfies readonly PileFieldDescriptor[]

const defaults = () => Object.fromEntries(PILE_FIELD_DESCRIPTORS.flatMap((item) => item.defaultValue === undefined ? [] : [[item.key, Array.isArray(item.defaultValue) ? [...item.defaultValue] : item.defaultValue]]))
export type PileBaseDefaults = Readonly<Required<Omit<PileInput, 'pileCode' | 'ratedPowerKw' | 'nonstandardTest'>>>
export const PILE_DEFAULTS = freeze(defaults()) as PileBaseDefaults
export function createDefaultPileConfig(pileType: 'AC' | 'DC'): Readonly<Omit<PileInput, 'pileCode'>> { return freeze({ ...defaults(), pileType, ratedPowerKw: pileType === 'AC' ? '7' : '120' }) as Readonly<Omit<PileInput, 'pileCode'>> }
