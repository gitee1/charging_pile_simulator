<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RefreshCw, Search } from '@lucide/vue'
import { ElButton, ElEmpty, ElInput, ElMessageBox, ElTag } from 'element-plus'
import WorkspacePageHeader from '../components/WorkspacePageHeader.vue'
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
    class="orders-view workspace-page"
    data-view="orders"
  >
    <WorkspacePageHeader title="订单中心" description="订单使用启动时锁定的计费模型、时钟与重试策略" />
    <div class="orders-content">
      <section class="order-panel workspace-card" aria-labelledby="orders-title">
        <header class="order-toolbar">
          <div class="order-heading">
            <h2 id="orders-title" class="workspace-card__title">订单记录</h2>
            <span class="workspace-list__count">{{ store.orders.length }} 条</span>
          </div>
          <div class="order-query" role="search" aria-label="查询订单">
            <div data-testid="order-query-input">
              <ElInput
                v-model="queryId"
                placeholder="输入完整订单号"
                aria-label="订单号"
                clearable
                @keyup.enter="queryOrder"
              >
                <template #prefix><Search :size="15" aria-hidden="true" /></template>
              </ElInput>
            </div>
            <ElButton type="primary" data-testid="order-query-submit" @click="queryOrder">
              查询
            </ElButton>
          </div>
        </header>
        <div v-if="store.orders.length" class="order-results" tabindex="0" role="region" aria-labelledby="orders-title">
          <table class="order-table" aria-labelledby="orders-title">
            <colgroup>
              <col class="order-column-id"><col class="order-column-status"><col><col class="order-column-action">
            </colgroup>
            <thead>
              <tr>
                <th scope="col">订单号</th>
                <th scope="col">状态</th>
                <th scope="col">启动快照</th>
                <th scope="col" class="order-action">补传</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="order in store.orders" :key="order.orderId" :data-order-id="order.orderId">
                <th scope="row" class="order-id">{{ order.orderId }}</th>
                <td>
                  <ElTag :type="tags[order.status]" disable-transitions>{{ labels[order.status] }}</ElTag>
                </td>
                <td>
                  <div class="order-snapshot">
                    <span>模型 <b>{{ order.modelCode }}</b></span>
                    <span>时钟偏移 <b>{{ order.clockOffsetMs }}</b> ms</span>
                    <span>重试 <b>{{ order.retryCount }}</b> 次</span>
                  </div>
                </td>
                <td class="order-action">
                  <ElButton :disabled="!store.canResend(order)" @click="resend(order)">
                    <RefreshCw :size="14" />补传
                  </ElButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <ElEmpty v-else :image-size="64" description="暂无订单" />
      </section>
    </div>
  </section>
</template>

<style scoped>
.orders-content {
  container: order-center / inline-size;
  display: flex;
  min-height: 0;
  flex: 1;
  padding: var(--workspace-gutter);
}

.order-panel {
  display: flex;
  min-width: 0;
  min-height: 0;
  align-self: flex-start;
  width: 100%;
  max-height: 100%;
  flex-direction: column;
  padding: 0;
}

.order-toolbar, .order-heading { display: flex; align-items: center; }
.order-toolbar {
  flex: none;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--color-border);
}

.order-heading { gap: 8px; }
.order-query {
  display: grid;
  width: min(100%, 384px);
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}

.order-query :deep(.el-input__wrapper), .order-query :deep(.el-button) { min-height: 36px; }
.order-query :deep(.el-input__prefix) { color: var(--text-secondary); }
.order-results {
  min-height: 0;
  overflow: auto;
  border-radius: 0 0 8px 8px;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.order-results:focus-visible { outline: 2px solid var(--accent-workspace); outline-offset: -2px; }
.order-table { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
.order-column-id { width: 32%; }
.order-column-status { width: 110px; }
.order-column-action { width: 104px; }
.order-table :is(th, td) { padding: 11px 14px; border-bottom: 1px solid var(--border-quiet); text-align: left; }
.order-table thead th {
  position: sticky;
  z-index: 1;
  top: 0;
  border-bottom-color: var(--color-border);
  background: var(--surface-muted);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
}

.order-table tbody tr:last-child > * { border-bottom: 0; }
.order-table tbody tr:nth-child(even) { background: #fafcfe; }
.order-table tbody tr:hover { background: var(--surface-selected); }
.order-id { font-size: 14px; font-variant-numeric: tabular-nums; font-weight: 650; line-height: 1.45; overflow-wrap: anywhere; }
.order-table :deep(.el-tag) { height: 26px; font-size: 12px; }
.order-snapshot {
  display: flex;
  flex-wrap: wrap;
  column-gap: 14px;
  row-gap: 3px;
  color: var(--text-secondary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.order-snapshot b { color: var(--text-workspace); font-weight: 600; }
.order-table .order-action { text-align: right; }
.order-action :deep(.el-button) { min-height: 34px; padding-inline: 10px; }
.order-action :deep(svg) { margin-right: 4px; }

@container order-center (max-width: 680px) {
  .order-column-id { width: 34%; }
  .order-column-status { width: 88px; }
  .order-column-action { width: 88px; }
  .order-table :is(th, td) { padding-inline: 10px; }
  .order-snapshot { column-gap: 9px; }
}
</style>
