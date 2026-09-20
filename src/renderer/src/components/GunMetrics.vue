<script setup lang="ts">
import type { GunSnapshot } from '../stores/guns'
import type { ProtocolFamily } from '../../../core/domain/pile-fields'

const props = defineProps<{ gun: GunSnapshot; pileType: 'AC' | 'DC'; protocolFamily?: ProtocolFamily }>()
const display = (value: string | number | undefined, unit: string) => value === undefined ? '--' : `${value} ${unit}`
const dcOnly = (value: string | number | undefined, unit: string) => props.pileType === 'AC' ? '--（协议置零）' : display(value, unit)
const duration = (minutes: number | undefined, seconds: number | undefined) => minutes === undefined && seconds === undefined ? '--' : `${minutes ?? 0} 分 ${seconds ?? 0} 秒`
const faultLabels: Readonly<Record<string, string>> = {
  device: '设备故障', 'device-fault': '设备故障', module: '模块故障', 'module-fault': '模块故障',
  temperature: '温度故障', smoke: '烟感故障', 'input-voltage': '输入电压故障', output: '输出故障',
  lock: '电子锁故障', 'electronic-lock': '电子锁故障',
}
const faultText = (faults: readonly string[]) => faults.length ? faults.map((fault) => faultLabels[fault] ?? fault).join('、') : '无'
</script>

<template>
  <dl
    v-if="protocolFamily === 'TWO_WHEEL'"
    class="gun-metrics two-wheel-metrics"
  >
    <div><dt>档位</dt><dd>{{ display(gun.gear, '档') }}</dd></div>
    <div><dt>剩余时间</dt><dd>{{ duration(gun.remainingMinutes, gun.remainingSeconds) }}</dd></div>
    <div><dt>累计时长</dt><dd>{{ duration(gun.elapsedMinutes, gun.elapsedSeconds) }}</dd></div>
    <div><dt>已充电量</dt><dd>{{ display(gun.chargedEnergyKwh, 'kWh') }}</dd></div>
    <div><dt>瞬时功率</dt><dd>{{ display(gun.instantaneousPowerW, 'W') }}</dd></div>
    <div><dt>金额</dt><dd>{{ display(gun.amountYuan, '元') }}</dd></div>
    <div class="wide">
      <dt>故障</dt>
      <dd>{{ faultText(gun.faults) }}</dd>
    </div>
  </dl>
  <dl
    v-else
    class="gun-metrics"
  >
    <div><dt>电压</dt><dd>{{ display(gun.voltageV, 'V') }}</dd></div>
    <div><dt>电流</dt><dd>{{ display(gun.currentA, 'A') }}</dd></div>
    <div><dt>功率</dt><dd>{{ display(gun.powerKw, 'kW') }}</dd></div>
    <div data-metric="soc">
      <dt>SOC</dt><dd>{{ dcOnly(gun.socPercent, '%') }}</dd>
    </div>
    <div><dt>充电电量</dt><dd>{{ display(gun.chargedEnergyKwh, 'kWh') }}</dd></div>
    <div><dt>计损电量</dt><dd>{{ display(gun.lossEnergyKwh, 'kWh') }}</dd></div>
    <div><dt>金额</dt><dd>{{ display(gun.amountYuan, '元') }}</dd></div>
    <div data-metric="gun-temperature">
      <dt>枪口温度</dt><dd>{{ display(gun.gunTemperatureCelsius, '°C') }}</dd>
    </div>
    <div data-metric="battery-temperature">
      <dt>电池最高温度</dt><dd>{{ dcOnly(gun.batteryMaxTemperatureCelsius, '°C') }}</dd>
    </div>
    <div><dt>累计时长</dt><dd>{{ display(gun.elapsedMinutes, '分钟') }}</dd></div>
    <div data-metric="remaining-time">
      <dt>剩余时间</dt><dd>{{ dcOnly(gun.remainingMinutes, '分钟') }}</dd>
    </div>
    <div class="wide">
      <dt>故障</dt><dd>{{ faultText(gun.faults) }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.gun-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1px;margin:0;overflow:hidden;border:1px solid var(--color-border);border-radius:6px;background:var(--color-border)}.gun-metrics>div{min-width:0;padding:8px;background:var(--color-surface)}.gun-metrics .wide{grid-column:span 3}dt{color:var(--color-muted);font-size:11px}dd{min-width:0;margin:3px 0 0;overflow:hidden;color:var(--color-text);font-size:12px;font-variant-numeric:tabular-nums;text-overflow:ellipsis;white-space:nowrap}
</style>
