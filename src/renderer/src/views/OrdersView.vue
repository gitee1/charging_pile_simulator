<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RefreshCw, Search } from '@lucide/vue'
import { ElButton, ElEmpty, ElInput, ElMessageBox, ElTag } from 'element-plus'
import { getDetailsStore, type DetailsStore, type OrderDetails, type OrderStatus } from '../stores/details'
const props = defineProps<{ store?: DetailsStore; confirmResend?: (order: OrderDetails) => Promise<boolean> }>()
const store = props.store ?? getDetailsStore()
const labels: Record<OrderStatus, string> = { active: '充电中', pending: '待确认', confirmed: '已确认', illegal: '非法账单', exhausted: '重试耗尽', 'zero-energy': '零电量' }
const tags: Record<OrderStatus, 'primary' | 'warning' | 'success' | 'danger' | 'info'> = { active: 'primary', pending: 'warning', confirmed: 'success', illegal: 'danger', exhausted: 'danger', 'zero-energy': 'info' }
const queryId = ref('')
async function resend(order: OrderDetails) { const confirmed = props.confirmResend ? await props.confirmResend(order) : await ElMessageBox.confirm(`确认补传订单 ${order.orderId}？`, '账单补传确认', { type: 'warning' }).then(() => true, () => false); if (confirmed) await store.resend(order.orderId) }
const queryOrder = () => queryId.value.trim() ? store.loadOrder(queryId.value.trim()) : Promise.resolve(false)
onMounted(() => { void store.loadOrders() })
</script>

<template>
  <section
    class="orders-view"
    data-view="orders"
  >
    <header>
      <div><h1>订单中心</h1><span>订单使用启动时锁定的计费模型、时钟与重试策略</span></div><div class="order-query">
        <div data-testid="order-query-input">
          <ElInput
            v-model="queryId"
            placeholder="输入订单号"
            clearable
            @keyup.enter="queryOrder"
          />
        </div><ElButton
          type="primary"
          data-testid="order-query-submit"
          @click="queryOrder"
        >
          <Search :size="14" />查询
        </ElButton>
      </div>
    </header>
    <div
      v-if="store.orders.length"
      class="order-table"
    >
      <div class="table-head">
        <span>订单</span><span>状态</span><span>启动快照</span><span>补传</span>
      </div><div
        v-for="order in store.orders"
        :key="order.orderId"
        class="order-row"
        :data-order-id="order.orderId"
      >
        <strong>{{ order.orderId }}</strong><ElTag :type="tags[order.status]">
          {{ labels[order.status] }}
        </ElTag><div><span>模型 {{ order.modelCode }}</span><span>时钟偏移 {{ order.clockOffsetMs }} ms</span><span>重试 {{ order.retryCount }} 次</span></div><ElButton
          :disabled="!store.canResend(order)"
          @click="resend(order)"
        >
          <RefreshCw :size="14" />补传
        </ElButton>
      </div>
    </div>
    <ElEmpty
      v-else
      :image-size="54"
      description="暂无订单"
    />
  </section>
</template>

<style scoped>
.orders-view{min-width:720px}header,header>div{display:flex;align-items:center}header{justify-content:space-between;gap:16px;padding-bottom:12px}header>div:first-child{align-items:baseline;gap:10px}h1{margin:0;font-size:16px}header span{color:var(--color-muted);font-size:11px}.order-query{width:330px;gap:6px}.order-table{border-top:1px solid var(--color-border)}.table-head,.order-row{display:grid;grid-template-columns:minmax(150px,1.1fr) 90px minmax(300px,2fr) 86px;align-items:center;gap:12px;padding:10px;border-bottom:1px solid var(--color-border)}.table-head{background:#f7f9fc;color:var(--color-muted);font-size:10px}.order-row{font-size:11px}.order-row>div{display:flex;gap:12px;color:var(--color-muted)}.order-row :deep(svg),.order-query :deep(svg){margin-right:4px}
</style>
