<script setup lang="ts">
import { computed, watch } from 'vue'
import { ElEmpty, ElTag } from 'element-plus'
import BillingPeriods from './BillingPeriods.vue'
import { getDetailsStore, RATE_FIELD_KEYS, type BillingModelDraft, type DetailsStore } from '../stores/details'
import { getAppStore } from '../stores/app-singleton'
const props = defineProps<{ store?: DetailsStore; selection?: { readonly selectedPileId: string | null; readonly revision?: number; readonly piles?: readonly { readonly id: string; readonly [key: string]: unknown }[] } }>()
const store = props.store ?? getDetailsStore()
const selection = props.selection ?? getAppStore()
const detail = computed(() => {
  const details = store.inspector
  return !selection || details?.pileCode === selection.selectedPileId ? details : null
})
const selectedPileConfig = computed(() => selection?.piles?.find((pile) => pile.id === selection.selectedPileId))
const rateLabels: Record<(typeof RATE_FIELD_KEYS)[number], string> = {
  sharpElectricityRate: '尖电费', sharpServiceRate: '尖服务费', peakElectricityRate: '峰电费', peakServiceRate: '峰服务费',
  flatElectricityRate: '平电费', flatServiceRate: '平服务费', valleyElectricityRate: '谷电费', valleyServiceRate: '谷服务费',
}
const rateValue = (model: BillingModelDraft, key: (typeof RATE_FIELD_KEYS)[number]) => {
  const raw = model[key]
  if (!/^-?\d+$/.test(raw)) return `${raw || '0'} 元/kWh`
  const negative = raw.startsWith('-')
  const digits = negative ? raw.slice(1) : raw
  return `${negative ? '-' : ''}${digits.slice(0, -5) || '0'}.${digits.padStart(5, '0').slice(-5)} 元/kWh`
}
watch(() => [selection?.selectedPileId ?? null, selection?.revision ?? 0] as const, ([pileId]) => { if (pileId) void store.loadInspector(pileId, selectedPileConfig.value) }, { immediate: true })
const watts = (deciWatts: number) => (deciWatts / 10).toFixed(1).replace(/[.]0$/, '') + ' W'
const minutes = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/[.]$/, '')) + ' 分钟'
const referenceMinutes = (baseMinutes: number, ratio: number) => minutes(baseMinutes * ratio / 100)
const yuanFromTenths = (value: number) => (value / 10).toFixed(1).replace(/[.]0$/, '') + ' 元'
const clockOffset = (offsetMs: number) => offsetMs === 0 ? '0 ms' : `${offsetMs > 0 ? '快' : '慢'} ${Math.abs(offsetMs).toLocaleString('zh-CN')} ms`
</script>

<template>
  <section class="inspector-panel">
    <header><h2>运行详情</h2><span v-if="detail">{{ detail.pileCode }}<template v-if="detail.gunCode"> · {{ detail.gunCode }} 枪</template></span></header>
    <ElEmpty
      v-if="!detail"
      :image-size="44"
      description="选择充电桩或订单查看详情"
    />
    <template v-else>
      <section v-if="detail.protocolFamily === 'TWO_WHEEL'" class="two-wheel-detail">
        <h3>两轮协议 C3 参数</h3>
        <p class="tw-caption">运行中显示模拟器当前 C3 参数；未启动时显示桩配置。</p>
        <template v-if="detail.twoWheelParameters">
          <div class="tw-settings-grid">
            <div><span>设备模式值</span><strong>{{ detail.twoWheelParameters.mode }}</strong></div>
            <div><span>音量值</span><strong>{{ detail.twoWheelParameters.volume }}</strong></div>
            <div><span>本地投币基准</span><strong>{{ detail.twoWheelParameters.localCoinMinutes }} 分钟</strong></div>
            <div><span>本地刷卡基准</span><strong>{{ detail.twoWheelParameters.localCardMinutes }} 分钟</strong></div>
            <div><span>刷卡扣费</span><strong>{{ yuanFromTenths(detail.twoWheelParameters.cardFee) }}</strong></div>
            <div><span>刷卡退费协议值</span><strong>{{ detail.twoWheelParameters.cardRefund }}</strong></div>
            <div><span>充满自停协议值</span><strong>{{ detail.twoWheelParameters.fullStop }}</strong></div>
            <div><span>浮充功率</span><strong>{{ watts(detail.twoWheelParameters.floatPower) }}</strong></div>
            <div><span>浮充时间</span><strong>{{ detail.twoWheelParameters.floatSeconds }} 秒</strong></div>
            <div><span>拔除检测时间</span><strong>{{ detail.twoWheelParameters.deductionSeconds }} 秒</strong></div>
            <div><span>温度保护协议值</span><strong>{{ detail.twoWheelParameters.temperatureProtection }}</strong></div>
          </div>
          <div class="gear-table-wrap">
            <table class="gear-table">
              <thead><tr><th>档位</th><th>功率</th><th>比例</th><th>投币参考</th><th>刷卡参考</th></tr></thead>
              <tbody>
                <tr v-for="(power, index) in detail.twoWheelParameters.gearPower" :key="index">
                  <th>{{ index + 1 }} 档</th>
                  <td>{{ watts(power) }}</td>
                  <td>{{ detail.twoWheelParameters.stageRatio[index] }}%</td>
                  <td>{{ referenceMinutes(detail.twoWheelParameters.localCoinMinutes, detail.twoWheelParameters.stageRatio[index] ?? 100) }}</td>
                  <td>{{ referenceMinutes(detail.twoWheelParameters.localCardMinutes, detail.twoWheelParameters.stageRatio[index] ?? 100) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="tw-note">参考时长按 C3 本地投币/刷卡基准 × 档位比例计算；不代表平台按金额启动时的固定时长。</p>
        </template>
        <ElEmpty v-else :image-size="32" description="暂无 C3 参数" />
      </section>
      <dl v-if="detail.protocolFamily !== 'TWO_WHEEL'">
        <div><dt>计费模型</dt><dd>本地模型 {{ detail.localModelCode || '--' }}<br>平台生效 {{ detail.effectiveModelCode || '--' }}</dd></div>
        <div>
          <dt>工作许可</dt><dd>
            <ElTag :type="detail.workAllowed === false ? 'danger' : 'success'">
              {{ detail.workAllowed === false ? '禁止充电' : '允许充电' }}
            </ElTag>
          </dd>
        </div>
        <div><dt>功率限制</dt><dd>额定功率 {{ detail.ratedPowerPercent ?? 100 }}%<br>有效上限 {{ detail.effectivePowerCapKw || '--' }} kW</dd></div>
      </dl>
      <section
        v-if="detail.protocolFamily !== 'TWO_WHEEL'"
        class="downlink-detail"
        data-testid="platform-downlinks"
      >
        <h3>平台下发</h3>
        <dl>
          <div>
            <dt>平台对时</dt>
            <dd v-if="detail.lastTimeSync">
              <strong>{{ detail.lastTimeSync.platformTime }}</strong>
              <small>接收<br>{{ detail.lastTimeSync.receivedAt }}</small>
              <small>相对本机 {{ clockOffset(detail.lastTimeSync.offsetMs) }}</small>
            </dd>
            <dd v-else class="downlink-empty">未收到对时</dd>
          </div>
          <div v-if="detail.effectiveClock">
            <dt>协议时钟</dt>
            <dd title="运行快照时间，包含已生效的本地测试偏移，不修改系统时间">{{ detail.effectiveClock }}</dd>
          </div>
          <div>
            <dt>二维码</dt>
            <dd v-if="detail.qrCode">
              <strong>{{ detail.qrCode.qrType === 0 ? '整桩共用' : '每枪独立' }}</strong>
              <small>接收 {{ detail.qrCode.receivedAt }}</small>
              <small>在枪卡片查看</small>
            </dd>
            <dd v-else class="downlink-empty">未收到平台二维码</dd>
          </div>
        </dl>
      </section>
      <section
        v-if="detail.protocolFamily !== 'TWO_WHEEL' && detail.billingModel"
        class="billing-model-detail"
      >
        <h3>平台生效模型明细</h3>
        <div class="rate-grid">
          <div
            v-for="key in RATE_FIELD_KEYS"
            :key="key"
          >
            <span>{{ rateLabels[key] }}</span><strong>{{ rateValue(detail.billingModel, key) }}</strong>
          </div>
        </div>
        <p>损耗率 {{ detail.billingModel.lossPercent }}%</p>
        <h4 class="periods-heading">计费时段</h4>
        <div class="readonly-periods">
          <BillingPeriods :model-value="detail.billingModel.periods" />
        </div>
      </section>
      <section
        v-if="detail.protocolFamily !== 'TWO_WHEEL' && detail.activeOrder"
        class="order-snapshot"
      >
        <h3>当前订单 {{ detail.activeOrder.orderId }}</h3><span>模型 {{ detail.activeOrder.modelCode || '--' }}</span><span>时钟偏移 {{ detail.activeOrder.clockOffsetMs ?? 0 }} ms</span><span>额定功率 {{ detail.activeOrder.ratedPowerKw || '--' }} kW</span>
      </section>
      <section v-if="detail.balances.length">
        <h3>卡余额</h3><div
          v-for="(balance, index) in detail.balances"
          :key="index"
          class="balance-row"
        >
          <span>卡片 {{ index + 1 }}</span><strong>{{ balance.balanceYuan }} 元</strong>
        </div>
      </section>
      <section v-if="detail.history.length">
        <h3>平台设置历史</h3><div
          v-for="(entry, index) in detail.history"
          :key="`${entry.at}:${index}`"
          class="history-row"
        >
          <time>{{ entry.at }}</time><span>{{ entry.summary }}</span>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.inspector-panel { min-width: 0; }
header {
  display: grid;
  gap: 5px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-quiet);
}
header h2 { margin: 0; color: var(--text-workspace); font-size: 16px; }
header span {
  color: var(--text-secondary);
  font-family: Consolas, "Microsoft YaHei", monospace;
  font-size: 12px;
  overflow-wrap: anywhere;
}
dl {
  display: grid;
  margin: 12px 0 0;
  padding-inline: 10px;
  border: 1px solid var(--border-quiet);
  border-radius: 8px;
  background: var(--surface-muted);
}
dl div {
  display: grid;
  grid-template-columns: 58px minmax(0, 1fr);
  align-items: baseline;
  gap: 5px;
  padding-block: 8px;
}
dl div + div { border-top: 1px solid var(--border-quiet); }
dt { color: var(--text-secondary); font-size: 11px; }
dd {
  min-width: 0;
  margin: 0;
  color: var(--text-workspace);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
dd :deep(.el-tag) { height: 23px; }
dd :deep(.el-tag--success) { --el-tag-text-color: var(--text-success); }
dd :deep(.el-tag--danger) { --el-tag-text-color: var(--text-danger); }
.inspector-panel section { margin-top: 15px; }
.inspector-panel h3 { margin: 0 0 6px; color: var(--text-workspace); font-size: 13px; overflow-wrap: anywhere; }
.downlink-detail dl { margin-top: 0; }
.downlink-detail dl div { grid-template-columns: 48px minmax(0, 1fr); }
.downlink-detail small { display: block; color: var(--text-secondary); font-size: 11px; }
.downlink-detail .downlink-empty { color: var(--text-secondary); }
.billing-model-detail, .two-wheel-detail { display: grid; gap: 7px; }
.billing-model-detail p, .tw-caption, .tw-note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.5;
}
.tw-settings-grid, .rate-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; }
.tw-settings-grid > div, .rate-grid > div {
  display: grid;
  min-width: 0;
  gap: 3px;
  padding: 6px 7px;
  border: 1px solid var(--border-quiet);
  border-radius: 6px;
  background: var(--surface-muted);
}
.tw-settings-grid span, .rate-grid span { color: var(--text-secondary); font-size: 10px; }
.tw-settings-grid strong, .rate-grid strong {
  color: var(--text-workspace);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.periods-heading { margin: 4px 0 0; color: var(--text-workspace); font-size: 12px; }
.readonly-periods :deep(.billing-periods) {
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 3px;
}
.readonly-periods :deep(button) { height: 31px; padding: 0; pointer-events: none; }
.readonly-periods :deep(button strong) { font-size: 11px; }
.gear-table-wrap { overflow-x: auto; }
.gear-table { width: 100%; border-collapse: collapse; }
.gear-table th, .gear-table td {
  padding: 5px 2px;
  border-bottom: 1px solid var(--border-quiet);
  font-size: 10px;
  line-height: 1.5;
  text-align: left;
}
.gear-table thead { color: var(--text-secondary); background: var(--surface-muted); }
.gear-table tbody th { font-weight: 600; }
.order-snapshot {
  display: grid;
  gap: 5px;
  padding: 10px;
  border: 1px solid var(--border-quiet);
  border-radius: 6px;
  background: var(--surface-muted);
  font-size: 11px;
}
.balance-row, .history-row {
  display: flex;
  justify-content: space-between;
  gap: 5px;
  padding-block: 7px;
  border-bottom: 1px solid var(--border-quiet);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.history-row { flex-direction: column; }
.history-row time { color: var(--text-secondary); font-variant-numeric: tabular-nums; }
</style>
