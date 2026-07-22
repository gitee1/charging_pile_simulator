<script setup lang="ts">
import { computed, watch } from 'vue'
import { ElEmpty, ElTag } from 'element-plus'
import BillingPeriods from './BillingPeriods.vue'
import { getDetailsStore, RATE_FIELD_KEYS, type BillingModelDraft, type DetailsStore } from '../stores/details'
import { getAppStore } from '../stores/app-singleton'
const props = defineProps<{ store?: DetailsStore; selection?: { readonly selectedPileId: string | null; readonly revision?: number } }>()
const store = props.store ?? getDetailsStore()
const detail = computed(() => store.inspector)
const selection = props.selection ?? getAppStore()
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
watch(() => [selection?.selectedPileId ?? null, selection?.revision ?? 0] as const, ([pileId]) => { if (pileId) void store.loadInspector(pileId) }, { immediate: true })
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
      <dl>
        <div><dt>计费模型</dt><dd>本地模型 {{ detail.localModelCode || '--' }}<br>平台生效 {{ detail.effectiveModelCode || '--' }}</dd></div>
        <div>
          <dt>工作许可</dt><dd>
            <ElTag :type="detail.workAllowed === false ? 'danger' : 'success'">
              {{ detail.workAllowed === false ? '禁止充电' : '允许充电' }}
            </ElTag>
          </dd>
        </div>
        <div><dt>功率限制</dt><dd>额定功率 {{ detail.ratedPowerPercent ?? 100 }}%<br>有效上限 {{ detail.effectivePowerCapKw || '--' }} kW</dd></div>
        <div><dt>有效时钟</dt><dd>{{ detail.effectiveClock || '--' }}</dd></div>
      </dl>
      <section
        v-if="detail.billingModel"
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
        <div class="readonly-periods">
          <BillingPeriods :model-value="detail.billingModel.periods" />
        </div>
      </section>
      <section
        v-if="detail.activeOrder"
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
          v-for="entry in detail.history"
          :key="`${entry.at}:${entry.summary}`"
          class="history-row"
        >
          <time>{{ entry.at }}</time><span>{{ entry.summary }}</span>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.inspector-panel{min-width:0}header{display:flex;align-items:baseline;justify-content:space-between;gap:8px}header h2{margin:0;font-size:14px}header span{overflow:hidden;color:var(--color-muted);font-size:10px;text-overflow:ellipsis}dl{display:grid;gap:0;margin:12px 0}dl div{display:grid;grid-template-columns:78px minmax(0,1fr);padding:9px 0;border-bottom:1px solid var(--color-border)}dt{color:var(--color-muted);font-size:11px}dd{min-width:0;margin:0;overflow-wrap:anywhere;font-size:11px;line-height:1.7}.inspector-panel section{margin-top:14px}.inspector-panel h3{margin:0 0 7px;font-size:12px}.billing-model-detail{display:grid;gap:8px}.billing-model-detail p{margin:0;color:var(--color-muted);font-size:10px}.rate-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.rate-grid div{display:grid;gap:2px;min-width:0;padding:6px;border:1px solid var(--color-border);border-radius:6px;background:#fff}.rate-grid span{color:var(--color-muted);font-size:10px}.rate-grid strong{overflow-wrap:anywhere;font-size:10px}.readonly-periods{overflow-x:auto}.readonly-periods :deep(.billing-periods){min-width:620px;grid-template-columns:repeat(8,minmax(48px,1fr))}.readonly-periods :deep(button){pointer-events:none}.order-snapshot{display:grid;gap:5px;padding:10px;border:1px solid var(--color-border);border-radius:6px;font-size:10px}.balance-row,.history-row{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--color-border);font-size:10px}.history-row{flex-direction:column}.history-row time{color:var(--color-muted)}
</style>
