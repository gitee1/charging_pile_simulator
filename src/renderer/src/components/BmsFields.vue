<script lang="ts">
import type { BmsDraft } from '../stores/scenarios'

export const BMS_FIELD_KEYS = [
  'bmsReportIntervalSeconds', 'bmsProtocolVersion', 'batteryType', 'ratedCapacityTenthsAh', 'ratedTotalVoltageTenths',
  'manufacturer', 'batteryPackSerial', 'manufactureYear', 'manufactureMonth', 'manufactureDay', 'chargeCount', 'property', 'vin', 'softwareVersion',
  'maxCellVoltageHundredths', 'maxChargeCurrentTenths', 'nominalEnergyTenths', 'maxTotalVoltageTenths', 'maxTemperatureCelsius', 'socTenthsPercent', 'currentBatteryVoltageRaw',
  'requestedVoltageTenths', 'requestedCurrentTenths', 'chargingMode',
] as const

export function scaledDecimalToProtocol(value: string, fractionDigits: number): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim())
  if (!match || (match[3]?.length ?? 0) > fractionDigits) throw new TypeError('小数精度无效')
  const magnitude = `${match[2]}${(match[3] ?? '').padEnd(fractionDigits, '0')}`.replace(/^0+(?=\d)/, '') || '0'
  return `${match[1]}${magnitude}` === '-0' ? '0' : `${match[1]}${magnitude}`
}

export function currentAmpsToWireRaw(value: string): number {
  const physicalTenths = Number(scaledDecimalToProtocol(value, 1))
  const raw = physicalTenths + 4000
  if (!Number.isInteger(raw) || raw < 0 || raw > 65535) throw new RangeError('电流超出 -400.0 到 6153.5 A')
  return raw
}

export function protocolToScaled(value: string | number, fractionDigits: number): string {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return ''
  return (numeric / 10 ** fractionDigits).toFixed(fractionDigits)
}

type Path = readonly [keyof BmsDraft] | readonly ['handshake', keyof BmsDraft['handshake']] | readonly ['parameters', keyof BmsDraft['parameters']] | readonly ['demand', keyof BmsDraft['demand']]
interface BmsField { key: typeof BMS_FIELD_KEYS[number]; label: string; group: string; path: Path; kind: 'text' | 'number' | 'select'; scale?: number; unit?: string; maxlength?: number; min?: number; max?: number; options?: readonly { value: number; label: string }[] }

const batteryTypes = [1, 2, 3, 4, 5, 6, 7, 8, 255].map((value) => ({ value, label: value === 255 ? '其他' : `类型 ${value}` }))
export const BMS_FIELDS: readonly BmsField[] = [
  { key: 'bmsReportIntervalSeconds', label: 'BMS 上报周期', group: '通用', path: ['bmsReportIntervalSeconds'], kind: 'number', unit: '秒', min: 1, max: 300 },
  { key: 'bmsProtocolVersion', label: 'BMS 协议版本', group: '7.3 握手', path: ['handshake', 'bmsProtocolVersion'], kind: 'text', maxlength: 6 },
  { key: 'batteryType', label: '电池类型', group: '7.3 握手', path: ['handshake', 'batteryType'], kind: 'select', options: batteryTypes },
  { key: 'ratedCapacityTenthsAh', label: '额定容量', group: '7.3 握手', path: ['handshake', 'ratedCapacityTenthsAh'], kind: 'number', scale: 1, unit: 'Ah', min: 0, max: 6553.5 },
  { key: 'ratedTotalVoltageTenths', label: '额定总电压', group: '7.3 握手', path: ['handshake', 'ratedTotalVoltageTenths'], kind: 'number', scale: 1, unit: 'V', min: 0, max: 6553.5 },
  { key: 'manufacturer', label: '厂商名称', group: '7.3 握手', path: ['handshake', 'manufacturer'], kind: 'text', maxlength: 4 },
  { key: 'batteryPackSerial', label: '电池包序列号', group: '7.3 握手', path: ['handshake', 'batteryPackSerial'], kind: 'text', maxlength: 8 },
  { key: 'manufactureYear', label: '生产年', group: '7.3 握手', path: ['handshake', 'manufactureYear'], kind: 'number', min: 1985, max: 2235 },
  { key: 'manufactureMonth', label: '生产月', group: '7.3 握手', path: ['handshake', 'manufactureMonth'], kind: 'number', min: 1, max: 12 },
  { key: 'manufactureDay', label: '生产日', group: '7.3 握手', path: ['handshake', 'manufactureDay'], kind: 'number', min: 1, max: 31 },
  { key: 'chargeCount', label: '充电次数', group: '7.3 握手', path: ['handshake', 'chargeCount'], kind: 'number', min: 0, max: 16777215 },
  { key: 'property', label: '产权', group: '7.3 握手', path: ['handshake', 'property'], kind: 'select', options: [{ value: 0, label: '租赁' }, { value: 1, label: '车自有' }] },
  { key: 'vin', label: 'VIN', group: '7.3 握手', path: ['handshake', 'vin'], kind: 'text', maxlength: 17 },
  { key: 'softwareVersion', label: '软件版本', group: '7.3 握手', path: ['handshake', 'softwareVersion'], kind: 'text', maxlength: 16 },
  { key: 'maxCellVoltageHundredths', label: '单体最高允许电压', group: '7.4 参数', path: ['parameters', 'maxCellVoltageHundredths'], kind: 'number', scale: 2, unit: 'V', min: 0, max: 24 },
  { key: 'maxChargeCurrentTenths', label: '最高允许电流', group: '7.4 参数', path: ['parameters', 'maxChargeCurrentTenths'], kind: 'number', scale: 1, unit: 'A', min: -400, max: 6153.5 },
  { key: 'nominalEnergyTenths', label: '标称总能量', group: '7.4 参数', path: ['parameters', 'nominalEnergyTenths'], kind: 'number', scale: 1, unit: 'kWh', min: 0, max: 1000 },
  { key: 'maxTotalVoltageTenths', label: '最高允许总电压', group: '7.4 参数', path: ['parameters', 'maxTotalVoltageTenths'], kind: 'number', scale: 1, unit: 'V', min: 0, max: 6553.5 },
  { key: 'maxTemperatureCelsius', label: '最高允许温度', group: '7.4 参数', path: ['parameters', 'maxTemperatureCelsius'], kind: 'number', unit: '°C', min: -50, max: 200 },
  { key: 'socTenthsPercent', label: '当前 SOC', group: '7.4 参数', path: ['parameters', 'socTenthsPercent'], kind: 'number', scale: 1, unit: '%', min: 0, max: 100 },
  { key: 'currentBatteryVoltageRaw', label: '当前电池电压', group: '7.4 参数', path: ['parameters', 'currentBatteryVoltageRaw'], kind: 'number', scale: 1, unit: 'V', min: 0, max: 6553.5 },
  { key: 'requestedVoltageTenths', label: '请求电压', group: '7.9 需求', path: ['demand', 'requestedVoltageTenths'], kind: 'number', scale: 1, unit: 'V', min: 0, max: 6553.5 },
  { key: 'requestedCurrentTenths', label: '请求电流', group: '7.9 需求', path: ['demand', 'requestedCurrentTenths'], kind: 'number', scale: 1, unit: 'A', min: -400, max: 6153.5 },
  { key: 'chargingMode', label: '充电模式', group: '7.9 需求', path: ['demand', 'chargingMode'], kind: 'select', options: [{ value: 1, label: '恒压' }, { value: 2, label: '恒流' }] },
]
</script>

<script setup lang="ts">
import { ElFormItem, ElInput, ElInputNumber, ElOption, ElSelect } from 'element-plus'

const props = defineProps<{ modelValue: BmsDraft }>()
const emit = defineEmits<{ 'update:modelValue': [value: BmsDraft] }>()
const groups = [...new Set(BMS_FIELDS.map(({ group }) => group))]

function raw(field: BmsField): string | number {
  const [group, key] = field.path
  const value = key === undefined ? props.modelValue[group] : (props.modelValue[group] as Record<string, string | number>)[key as string]
  return value as string | number
}
function display(field: BmsField): string | number { return field.scale ? protocolToScaled(raw(field), field.scale) : raw(field) }
function update(field: BmsField, value: string | number | undefined) {
  if (value === undefined) return
  const clone = JSON.parse(JSON.stringify(props.modelValue)) as BmsDraft
  const next = field.scale ? scaledDecimalToProtocol(String(value), field.scale) : value
  const [group, key] = field.path
  if (key === undefined) (clone as unknown as Record<string, unknown>)[group] = next
  else (clone[group] as unknown as Record<string, unknown>)[key as string] = next
  emit('update:modelValue', clone)
}
</script>

<template>
  <section class="bms-fields">
    <fieldset
      v-for="group in groups"
      :key="group"
    >
      <legend>{{ group }}</legend>
      <div class="bms-grid">
        <ElFormItem
          v-for="field in BMS_FIELDS.filter((item) => item.group === group)"
          :key="field.key"
          :label="field.label"
          :data-bms-field="field.key"
        >
          <ElSelect
            v-if="field.kind === 'select'"
            :model-value="raw(field)"
            @update:model-value="update(field, $event)"
          >
            <ElOption
              v-for="option in field.options"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </ElSelect>
          <ElInputNumber
            v-else-if="field.kind === 'number'"
            :model-value="Number(display(field))"
            :min="field.min"
            :max="field.max"
            :step="field.scale ? 1 / 10 ** field.scale : 1"
            :precision="field.scale"
            controls-position="right"
            @update:model-value="update(field, $event)"
          />
          <ElInput
            v-else
            :model-value="String(raw(field))"
            :maxlength="field.maxlength"
            @update:model-value="update(field, $event)"
          />
          <span
            v-if="field.unit"
            class="unit"
          >{{ field.unit }}</span>
        </ElFormItem>
      </div>
    </fieldset>
  </section>
</template>

<style scoped>
.bms-fields{display:flex;flex-direction:column;gap:10px}fieldset{min-width:0;margin:0;padding:10px;border:1px solid var(--color-border);border-radius:6px}legend{padding:0 6px;color:var(--color-muted);font-size:12px}.bms-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 12px}.bms-grid :deep(.el-form-item){min-width:0;margin-bottom:12px}.bms-grid :deep(.el-form-item__content){min-width:0;flex-wrap:nowrap}.bms-grid :deep(.el-input-number),.bms-grid :deep(.el-select){width:100%}.unit{flex:none;margin-left:5px;color:var(--color-muted);font-size:11px}
</style>
