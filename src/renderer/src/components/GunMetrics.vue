<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { GunSnapshot } from '../stores/guns'
import type { ProtocolFamily } from '../../../core/domain/pile-fields'

const props = defineProps<{ gun: GunSnapshot; pileType: 'AC' | 'DC'; protocolFamily?: ProtocolFamily }>()
const display = (value: string | number | undefined, unit: string) => value === undefined ? '--' : `${value} ${unit}`
const dcOnly = (value: string | number | undefined, unit: string) => props.pileType === 'AC' ? '--（协议置零）' : display(value, unit)
const clockNow = ref(Date.now())
const snapshotReceivedAt = ref(clockNow.value)
let clockTimer: ReturnType<typeof setInterval> | undefined
let mounted = false

const startClock = () => {
  if (clockTimer || props.protocolFamily !== 'TWO_WHEEL' || props.gun.phase !== 'charging') return
  clockTimer = setInterval(() => { clockNow.value = Date.now() }, 1000)
}
const stopClock = () => {
  if (!clockTimer) return
  clearInterval(clockTimer)
  clockTimer = undefined
}
const liveDuration = (minutes: number | undefined, seconds: number | undefined, countdown: boolean) => {
  if (minutes === undefined && seconds === undefined) return '--'
  const reportedSeconds = (minutes ?? 0) * 60 + (seconds ?? 0)
  const elapsedSinceSnapshot = props.protocolFamily === 'TWO_WHEEL' && props.gun.phase === 'charging'
    ? Math.max(0, Math.floor((clockNow.value - snapshotReceivedAt.value) / 1000))
    : 0
  const totalSeconds = countdown
    ? Math.max(0, reportedSeconds - elapsedSinceSnapshot)
    : reportedSeconds + elapsedSinceSnapshot
  return `${Math.floor(totalSeconds / 60)} 分 ${totalSeconds % 60} 秒`
}

watch(() => props.gun, (gun) => {
  snapshotReceivedAt.value = Date.now()
  clockNow.value = snapshotReceivedAt.value
  if (mounted && gun.phase === 'charging') startClock()
  else stopClock()
})
onMounted(() => {
  mounted = true
  startClock()
})
onBeforeUnmount(stopClock)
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
    <div class="primary-reading power-reading"><dt>瞬时功率</dt><dd>{{ display(gun.instantaneousPowerW, 'W') }}</dd></div>
    <div class="primary-reading"><dt>档位</dt><dd>{{ display(gun.gear, '档') }}</dd></div>
    <div class="primary-reading"><dt>剩余时间</dt><dd>{{ liveDuration(gun.remainingMinutes, gun.remainingSeconds, true) }}</dd></div>
    <div><dt>累计时长</dt><dd>{{ liveDuration(gun.elapsedMinutes, gun.elapsedSeconds, false) }}</dd></div>
    <div><dt>已充电量</dt><dd>{{ display(gun.chargedEnergyKwh, 'kWh') }}</dd></div>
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
    <div class="primary-reading"><dt>电压</dt><dd>{{ display(gun.voltageV, 'V') }}</dd></div>
    <div class="primary-reading"><dt>电流</dt><dd>{{ display(gun.currentA, 'A') }}</dd></div>
    <div class="primary-reading power-reading"><dt>功率</dt><dd>{{ display(gun.powerKw, 'kW') }}</dd></div>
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
    <div class="fault-reading">
      <dt>故障</dt><dd>{{ faultText(gun.faults) }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.gun-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--border-quiet);
  border-radius: 8px;
  background: var(--border-quiet);
}
.gun-metrics > div { min-width: 0; padding: 8px 10px; background: var(--color-surface); }
.gun-metrics .wide { grid-column: 1 / -1; }
.gun-metrics .primary-reading { padding-block: 10px; background: var(--surface-muted); }
.gun-metrics .power-reading { background: var(--power-surface, var(--surface-muted)); }
dt { color: var(--text-secondary); font-size: 11px; line-height: 1.4; }
dd {
  min-width: 0;
  margin: 3px 0 0;
  color: var(--text-workspace);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 550;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.primary-reading dd { margin-top: 4px; font-size: clamp(16px, 4.6cqi, 23px); font-weight: 700; letter-spacing: -0.025em; }
.power-reading dd { color: var(--power-ink, var(--text-workspace)); }
.two-wheel-metrics .primary-reading:not(.power-reading) dd { font-size: clamp(13px, 3.8cqi, 18px); }
@container (max-width: 335px) {
  .gun-metrics > div { padding-inline: 7px; }
  .primary-reading dd { font-size: 15px; }
  .two-wheel-metrics .primary-reading:not(.power-reading) dd { font-size: 13px; }
}
</style>
