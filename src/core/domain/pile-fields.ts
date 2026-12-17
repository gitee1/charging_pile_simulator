export const MAX_CONFIGURED_PILES = 1_000

export type FieldControl = 'text' | 'number' | 'decimal' | 'select' | 'number-list'
export type ProtocolFamily = 'V16' | 'TWO_WHEEL'
export const TWO_WHEEL_STANDARD_GEAR_COUNT = 5

interface ConnectionPileInput {
  gunQrCodeLinks?: Record<string, string>
  gunDisplayNames?: Record<string, string>
  pileCode: string
  displayName?: string
  pileType?: 'AC' | 'DC'
  networkType?: 'SIM' | 'LAN' | 'WAN' | 'OTHER'
  simNumber?: string
  carrier?: 'MOBILE' | 'TELECOM' | 'UNICOM' | 'OTHER'
  host?: string
  port?: number
  loginTimeout?: number
  heartbeatInterval?: number
  reconnectDelays?: number[]
}

export interface V16PileInput extends ConnectionPileInput {
  protocolFamily?: 'V16'
  ratedPowerKw: string
  gunCount?: number
  protocolVersion?: number
  programVersion?: string
  authTimeout?: number
  idleRealtimeInterval?: number
  chargingRealtimeInterval?: number
  bmsInterval?: number
  disconnectPolicy?: 'CONTINUE_LOCAL_CHARGING' | 'STOP_IMMEDIATELY'
  unpluggedStartPolicy?: 'V16_WAIT_60_SECONDS' | 'STRICT_IMMEDIATE_FAILURE'
  billRetryPolicy?: 'THIRTY_SECOND_THREE_RETRIES' | 'FIVE_MINUTE_ONCE' | 'COMBINED_COMPATIBLE'
  defaultScenarioId?: string
  nonstandardTest?: boolean
}

export interface TwoWheelPileInput extends Omit<ConnectionPileInput, 'simNumber'> {
  protocolFamily: 'TWO_WHEEL'
  portCount?: number
  protocolVersion?: number
  simNumber: string
  moduleId: string
  hardwareVersion: string
  softwareId: string
  softwareVersion: number
  signal: number
  mode?: number
  volume?: number
  localCoinMinutes?: number
  localCardMinutes?: number
  cardFee?: number
  cardRefund?: number
  gearPower?: number[]
  stageRatio?: number[]
  fullStop?: number
  floatPower?: number
  floatSeconds?: number
  deductionSeconds?: number
  password?: number
  temperatureProtection?: number
  extendedGearPower?: number[]
  extendedStageRatio?: number[]
}

export type PileInput = V16PileInput | TwoWheelPileInput
export type PileFieldKey = Exclude<keyof V16PileInput, 'protocolFamily' | 'nonstandardTest'> | Exclude<keyof TwoWheelPileInput, 'protocolFamily'>
export interface PileFieldDescriptor {
  readonly key: PileFieldKey
  readonly label: string
  readonly control: FieldControl
  readonly defaultValue?: unknown
  readonly range?: readonly [number, number]
  readonly options?: readonly string[]
  readonly fractionDigits?: number
  readonly defaultByPileType?: Readonly<Record<'AC' | 'DC', string>>
}

const freeze = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) freeze(nested)
    Object.freeze(value)
  }
  return value
}

const field = (value: PileFieldDescriptor): PileFieldDescriptor => freeze({
  ...value,
  ...(value.options ? { options: [...value.options] } : {}),
  ...(value.range ? { range: [...value.range] as [number, number] } : {}),
})

export const PILE_FIELD_DESCRIPTORS = Object.freeze([
  field({ key: 'pileCode', label: '桩号', control: 'text' }),
  field({ key: 'displayName', label: '自定义名称', control: 'text', range: [0, 40], defaultValue: '' }),
  field({ key: 'pileType', label: '桩类型', control: 'select', options: ['AC', 'DC'], defaultValue: 'DC' }),
  field({ key: 'ratedPowerKw', label: '额定功率(kW)', control: 'decimal', fractionDigits: 3, defaultByPileType: { AC: '7', DC: '120' } }),
  field({ key: 'gunCount', label: '枪数量', control: 'number', range: [1, 8], defaultValue: 2 }),
  field({ key: 'protocolVersion', label: '协议版本', control: 'number', range: [10, 99], defaultValue: 16 }),
  field({ key: 'programVersion', label: '程序版本', control: 'text', range: [1, 8], defaultValue: 'V1.0' }),
  field({ key: 'networkType', label: '网络类型', control: 'select', options: ['SIM', 'LAN', 'WAN', 'OTHER'], defaultValue: 'SIM' }),
  field({ key: 'simNumber', label: 'SIM卡号', control: 'text', range: [0, 20], defaultValue: '' }),
  field({ key: 'carrier', label: '运营商', control: 'select', options: ['MOBILE', 'TELECOM', 'UNICOM', 'OTHER'], defaultValue: 'OTHER' }),
  field({ key: 'host', label: '平台主机', control: 'text', defaultValue: '127.0.0.1' }),
  field({ key: 'port', label: '平台端口', control: 'number', range: [1, 65535], defaultValue: 9000 }),
  field({ key: 'loginTimeout', label: '登录应答超时', control: 'number', range: [1, 60], defaultValue: 10 }),
  field({ key: 'authTimeout', label: '鉴权应答超时', control: 'number', range: [1, 120], defaultValue: 30 }),
  field({ key: 'heartbeatInterval', label: '心跳周期', control: 'number', range: [1, 300], defaultValue: 10 }),
  field({ key: 'idleRealtimeInterval', label: '空闲实时数据周期', control: 'number', range: [1, 3600], defaultValue: 300 }),
  field({ key: 'chargingRealtimeInterval', label: '充电实时数据周期', control: 'number', range: [1, 300], defaultValue: 15 }),
  field({ key: 'bmsInterval', label: 'BMS数据周期', control: 'number', range: [1, 300], defaultValue: 15 }),
  field({ key: 'reconnectDelays', label: '重连退避', control: 'number-list', range: [1, 300], defaultValue: [1, 2, 5, 10, 30] }),
  field({ key: 'disconnectPolicy', label: '充电断网策略', control: 'select', options: ['CONTINUE_LOCAL_CHARGING', 'STOP_IMMEDIATELY'], defaultValue: 'CONTINUE_LOCAL_CHARGING' }),
  field({ key: 'unpluggedStartPolicy', label: '未插枪启动策略', control: 'select', options: ['V16_WAIT_60_SECONDS', 'STRICT_IMMEDIATE_FAILURE'], defaultValue: 'V16_WAIT_60_SECONDS' }),
  field({ key: 'billRetryPolicy', label: '账单重试策略', control: 'select', options: ['THIRTY_SECOND_THREE_RETRIES', 'FIVE_MINUTE_ONCE', 'COMBINED_COMPATIBLE'], defaultValue: 'THIRTY_SECOND_THREE_RETRIES' }),
  field({ key: 'defaultScenarioId', label: '默认充电场景', control: 'text', defaultValue: 'normal' }),
]) satisfies readonly PileFieldDescriptor[]

export const TWO_WHEEL_FIELD_DESCRIPTORS = Object.freeze([
  field({ key: 'pileCode', label: '主板编号/桩号', control: 'text', range: [16, 16] }),
  field({ key: 'displayName', label: '自定义名称', control: 'text', range: [0, 40], defaultValue: '' }),
  field({ key: 'portCount', label: '端口数量', control: 'number', range: [1, 8], defaultValue: 2 }),
  field({ key: 'protocolVersion', label: '协议版本', control: 'number', range: [10, 99], defaultValue: 58 }),
  field({ key: 'networkType', label: '网络类型', control: 'select', options: ['SIM', 'LAN', 'WAN', 'OTHER'], defaultValue: 'SIM' }),
  field({ key: 'simNumber', label: 'SIM卡号', control: 'text', range: [20, 20], defaultValue: '13800138000000000000' }),
  field({ key: 'carrier', label: '运营商', control: 'select', options: ['MOBILE', 'TELECOM', 'UNICOM', 'OTHER'], defaultValue: 'OTHER' }),
  field({ key: 'host', label: '平台主机', control: 'text', defaultValue: '127.0.0.1' }),
  field({ key: 'port', label: '平台端口', control: 'number', range: [1, 65535], defaultValue: 9000 }),
  field({ key: 'loginTimeout', label: '登录应答超时', control: 'number', range: [1, 60], defaultValue: 10 }),
  field({ key: 'heartbeatInterval', label: '心跳周期', control: 'number', range: [1, 300], defaultValue: 10 }),
  field({ key: 'reconnectDelays', label: '重连退避', control: 'number-list', range: [1, 300], defaultValue: [1, 2, 5, 10, 30] }),
  field({ key: 'moduleId', label: '模块编号', control: 'text', range: [16, 16], defaultValue: '6543210987654321' }),
  field({ key: 'hardwareVersion', label: '硬件版本', control: 'text', range: [1, 8], defaultValue: 'SH02HA01' }),
  field({ key: 'softwareId', label: '软件编号', control: 'text', range: [1, 8], defaultValue: 'SIM10000' }),
  field({ key: 'softwareVersion', label: '软件版本号', control: 'number', range: [0, 65535], defaultValue: 100 }),
  field({ key: 'signal', label: '信号强度', control: 'number', range: [0, 255], defaultValue: 31 }),
  field({ key: 'mode', label: '设备运行模式', control: 'number', range: [0, 2], defaultValue: 0 }),
  field({ key: 'volume', label: '音量', control: 'number', range: [0, 8], defaultValue: 4 }),
  field({ key: 'localCoinMinutes', label: '本地投币时间(分钟)', control: 'number', range: [0, 999], defaultValue: 240 }),
  field({ key: 'localCardMinutes', label: '本地刷卡时间(分钟)', control: 'number', range: [0, 999], defaultValue: 240 }),
  field({ key: 'cardFee', label: '刷卡扣费(0.1元)', control: 'number', range: [0, 250], defaultValue: 10 }),
  field({ key: 'cardRefund', label: '刷卡退费', control: 'number', range: [0, 1], defaultValue: 0 }),
  field({ key: 'gearPower', label: '1-5档功率(0.1W)', control: 'number-list', range: [0, 9990], defaultValue: [1000, 2000, 3000, 4000, 5000] }),
  field({ key: 'stageRatio', label: '1-5档分档比例(%)', control: 'number-list', range: [1, 100], defaultValue: [100, 100, 100, 100, 100] }),
  field({ key: 'fullStop', label: '充满自停', control: 'number', range: [0, 1], defaultValue: 1 }),
  field({ key: 'floatPower', label: '浮充功率(0.1W)', control: 'number', range: [10, 500], defaultValue: 100 }),
  field({ key: 'floatSeconds', label: '浮充时间(秒)', control: 'number', range: [120, 10800], defaultValue: 1800 }),
  field({ key: 'deductionSeconds', label: '拔除检测时间(秒)', control: 'number', range: [5, 3600], defaultValue: 300 }),
  field({ key: 'password', label: '参数密码', control: 'number', range: [0, 65535], defaultValue: 8888 }),
  field({ key: 'temperatureProtection', label: '温度保护值', control: 'number', range: [50, 255], defaultValue: 255 }),
  field({ key: 'extendedGearPower', label: '6-8档功率(0.1W)', control: 'number-list', range: [0, 9990], defaultValue: [1000, 1000, 1000] }),
  field({ key: 'extendedStageRatio', label: '6-8档分档比例(%)', control: 'number-list', range: [1, 100], defaultValue: [100, 100, 100] }),
]) satisfies readonly PileFieldDescriptor[]

const defaults = () => Object.fromEntries(PILE_FIELD_DESCRIPTORS.flatMap((item) => item.defaultValue === undefined ? [] : [[item.key, Array.isArray(item.defaultValue) ? [...item.defaultValue] : item.defaultValue]]))
export type PileBaseDefaults = Readonly<Partial<Omit<V16PileInput, 'pileCode'>>>
export const PILE_DEFAULTS = freeze(defaults()) as PileBaseDefaults

export function createDefaultPileConfig(pileType: 'AC' | 'DC'): Readonly<Omit<V16PileInput, 'pileCode'>> {
  return freeze({ ...defaults(), gunQrCodeLinks: {}, gunDisplayNames: {}, pileType, protocolFamily: 'V16' as const, ratedPowerKw: pileType === 'AC' ? '7' : '120' }) as Readonly<Omit<V16PileInput, 'pileCode'>>
}

export function createDefaultTwoWheelPileConfig(): Readonly<Omit<TwoWheelPileInput, 'pileCode'>> {
  const values = Object.fromEntries(TWO_WHEEL_FIELD_DESCRIPTORS
    .filter(({ key }) => key !== 'pileCode')
    .flatMap((item) => item.defaultValue === undefined ? [] : [[item.key, Array.isArray(item.defaultValue) ? [...item.defaultValue] : item.defaultValue]]))
  return freeze({ ...values, gunQrCodeLinks: {}, gunDisplayNames: {}, protocolFamily: 'TWO_WHEEL' as const, pileType: 'AC' as const }) as Readonly<Omit<TwoWheelPileInput, 'pileCode'>>
}
