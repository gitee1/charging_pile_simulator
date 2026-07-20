<script setup lang="ts">
import type { GunSnapshot } from '../stores/guns'

const props = defineProps<{ gun: GunSnapshot; pileType: 'AC' | 'DC' }>()
const display = (value: string | number | undefined, unit: string) => value === undefined ? '--' : `${value} ${unit}`
const dcOnly = (value: string | number | undefined, unit: string) => props.pileType === 'AC' ? '--（协议置零）' : display(value, unit)
</script>

<template>
  <dl class="gun-metrics">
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
      <dt>故障</dt><dd>{{ gun.faults.length ? gun.faults.join('、') : '无' }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.gun-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1px;margin:0;overflow:hidden;border:1px solid var(--color-border);border-radius:6px;background:var(--color-border)}.gun-metrics>div{min-width:0;padding:8px;background:var(--color-surface)}.gun-metrics .wide{grid-column:span 3}dt{color:var(--color-muted);font-size:11px}dd{min-width:0;margin:3px 0 0;overflow:hidden;color:var(--color-text);font-size:12px;font-variant-numeric:tabular-nums;text-overflow:ellipsis;white-space:nowrap}
</style>
