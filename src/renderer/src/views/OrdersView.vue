<script setup lang="ts">
import { computed, onMounted, reactive, ref, useTemplateRef } from 'vue'
import { RefreshCw, Search } from '@lucide/vue'
import { ElButton, ElCheckbox, ElConfigProvider, ElDatePicker, ElEmpty, ElInput, ElMessageBox, ElOption, ElPopover, ElSelect, ElTag } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { ORDER_STATUSES, type OrderListItem, type OrderStatus, type RequestOf } from '../../../shared/ipc-contract'
import WorkspacePageHeader from '../components/WorkspacePageHeader.vue'
import { getDetailsStore, readableTime, type DetailsStore } from '../stores/details'

const props = defineProps<{ store?: DetailsStore; confirmResend?: (order: OrderListItem) => Promise<boolean> }>()
const store = props.store ?? getDetailsStore()
type OrderFilters = Omit<RequestOf<'orderList'>, 'pageSize' | 'page' | 'cursor'>
const pageSize = 50
const labels: Record<OrderStatus, string> = { active: '充电中', pending: '待确认', confirmed: '已确认', illegal: '非法账单', exhausted: '重试耗尽', 'zero-energy': '零电量' }
const tags: Record<OrderStatus, 'primary' | 'warning' | 'success' | 'danger' | 'info'> = { active: 'primary', pending: 'warning', confirmed: 'success', illegal: 'danger', exhausted: 'danger', 'zero-energy': 'info' }
const textFields = [
  { key: 'keyword', label: '订单号', placeholder: '输入部分或完整订单号' },
  { key: 'pileKeyword', label: '桩', placeholder: '桩名或桩号' },
  { key: 'gunKeyword', label: '枪口 / 端口', placeholder: '名称或编号' },
] as const
const dateFields = [
  { key: 'from', label: '充电开始时间从', defaultTime: new Date(2000, 0, 1) },
  { key: 'to', label: '充电开始时间至', defaultTime: new Date(2000, 0, 1, 23, 59, 59) },
] as const

const emptyDraft = () => ({
  keyword: '', pileKeyword: '', gunKeyword: '', status: '' as OrderStatus | '',
  from: null as Date | null, to: null as Date | null, resendable: false,
})
const draft = reactive(emptyDraft())
const filters = ref<OrderFilters>({})
const filterError = ref('')
const resendFeedback = ref<{ text: string; error?: boolean }>()
const resendTarget = ref<OrderListItem>()
const sending = ref(false)
const orderViewport = useTemplateRef('orderViewport')
const busy = computed(() => store.orderPage.loading || Boolean(resendTarget.value))
const pageCount = computed(() => Math.max(1, Math.ceil(store.orderPage.total / pageSize)))
const emptyDescription = computed(() => {
  if (store.orderPage.loading) return '正在加载订单…'
  if (store.orderPage.error) return '点击刷新重试'
  return Object.keys(filters.value).length ? '未找到符合条件的订单' : '暂无订单记录'
})

const deviceLabel = (order: OrderListItem) => order.protocolFamily === 'TWO_WHEEL' ? '端口' : '枪口'
const rowKey = (order: OrderListItem) => `${order.pileId}:${order.gunCode}:${order.orderId}`
const timeText = (value?: number) => readableTime(value) || '—'

async function loadPage(page: number, nextFilters = filters.value) {
  if (busy.value) return
  filterError.value = ''
  resendFeedback.value = undefined
  if (await store.loadOrders({ ...nextFilters, pageSize, page })) {
    filters.value = nextFilters
    if (orderViewport.value) orderViewport.value.scrollTop = 0
  }
}

function queryOrders() {
  const start = draft.from?.getTime()
  const end = draft.to?.getTime()
  const from = start === undefined ? undefined : Math.floor(start / 1000) * 1000
  // Include the entire last second shown by the picker.
  const to = end === undefined ? undefined : Math.floor(end / 1000) * 1000 + 999
  if ([from, to].some((time) => time !== undefined && (!Number.isSafeInteger(time) || time < 0))) {
    filterError.value = '请选择有效的充电开始时间。'
    return
  }
  if (from !== undefined && to !== undefined && from > to) {
    filterError.value = '充电开始时间的起点不能晚于终点。'
    return
  }

  const nextFilters: OrderFilters = {}
  for (const { key } of textFields) {
    const keyword = draft[key].trim()
    if (keyword) nextFilters[key] = keyword
  }
  if (draft.status) nextFilters.status = draft.status
  if (from !== undefined) nextFilters.from = from
  if (to !== undefined) nextFilters.to = to
  if (draft.resendable) nextFilters.resendable = true
  return loadPage(1, nextFilters)
}

function resetFilters() {
  Object.assign(draft, emptyDraft())
  return loadPage(1, {})
}

async function resend(order: OrderListItem) {
  if (busy.value || order.resendDisabledReason) return
  resendTarget.value = order
  try {
    const location = `${order.pileName || order.pileCode} · ${order.gunName || `${deviceLabel(order)} ${order.gunCode}`}`
    const confirmed = props.confirmResend
      ? await props.confirmResend(order)
      : await ElMessageBox.confirm(`确认补传 ${location} 的订单 ${order.orderId}？`, '账单补传确认', {
        type: 'warning', confirmButtonText: '确认补传', cancelButtonText: '取消',
      }).then(() => true, () => false)
    if (!confirmed) return
    sending.value = true
    resendFeedback.value = undefined
    try {
      await store.resendOrder(order)
      resendFeedback.value = { text: '补传请求已发送。' }
    } catch (error) {
      resendFeedback.value = { text: error instanceof Error ? error.message : '补传失败，请刷新后重试。', error: true }
    }
    await store.loadOrders({ ...filters.value, pageSize, page: store.orderPage.page })
  } finally {
    sending.value = false
    resendTarget.value = undefined
  }
}

onMounted(() => { void loadPage(1) })
</script>

<template>
  <section
    class="orders-view workspace-page"
    data-view="orders"
  >
    <WorkspacePageHeader title="订单中心" description="查看充电明细、平台回执和补传状态" />
    <div class="orders-content">
      <section class="order-panel workspace-card" aria-labelledby="orders-title">
        <header class="order-toolbar">
          <h2 id="orders-title" class="workspace-card__title">订单记录</h2>
          <ElButton :disabled="busy" @click="loadPage(store.orderPage.page)">
            <RefreshCw :size="15" aria-hidden="true" />刷新
          </ElButton>
        </header>

        <form class="order-filters" role="search" aria-label="查询订单" @submit.prevent="queryOrders">
          <div class="order-basic-filters">
            <div v-for="field in textFields" :key="field.key" class="order-filter-field" :data-order-filter="field.key">
              <label :for="`order-${field.key}`">{{ field.label }}</label>
              <ElInput
                :id="`order-${field.key}`"
                v-model="draft[field.key]"
                :placeholder="field.placeholder"
                maxlength="128"
                clearable
              >
                <template v-if="field.key === 'keyword'" #prefix><Search :size="15" aria-hidden="true" /></template>
              </ElInput>
            </div>
            <div class="order-filter-field" data-order-filter="status">
              <label for="order-status">订单状态</label>
              <ElSelect id="order-status" v-model="draft.status" placeholder="全部状态" clearable>
                <ElOption v-for="status in ORDER_STATUSES" :key="status" :label="labels[status]" :value="status" />
              </ElSelect>
            </div>
          </div>
          <div class="order-filter-bottom">
            <ElConfigProvider :locale="zhCn">
              <div class="order-time-filters">
                <div v-for="field in dateFields" :key="field.key" class="order-filter-field" :data-order-filter="field.key">
                  <label :for="`order-${field.key}`">{{ field.label }}</label>
                  <ElDatePicker
                    :id="`order-${field.key}`"
                    v-model="draft[field.key]"
                    type="datetime"
                    format="YYYY-MM-DD HH:mm:ss"
                    placeholder="不限时间"
                    :default-time="field.defaultTime"
                  />
                </div>
              </div>
            </ElConfigProvider>
            <div class="order-filter-actions">
              <ElCheckbox v-model="draft.resendable" label="仅看可补传" />
              <div class="order-buttons">
                <ElButton :disabled="busy" @click="resetFilters">重置</ElButton>
                <ElButton type="primary" native-type="submit" :loading="store.orderPage.loading" :disabled="busy">
                  查询
                </ElButton>
              </div>
            </div>
          </div>
        </form>

        <p v-if="filterError || store.orderPage.error" class="order-feedback is-error" role="alert">
          {{ filterError || store.orderPage.error }}
        </p>
        <p v-if="resendFeedback" class="order-feedback" :class="{ 'is-error': resendFeedback.error }" :role="resendFeedback.error ? 'alert' : 'status'">
          {{ resendFeedback.text }}
        </p>

        <div ref="orderViewport" class="order-results" tabindex="0" role="region" aria-labelledby="orders-title" :aria-busy="store.orderPage.loading">
          <table v-if="store.orderPage.items.length" class="order-table" aria-labelledby="orders-title">
            <colgroup>
              <col><col class="order-column-location"><col class="order-column-time"><col class="order-column-amount"><col class="order-column-action">
            </colgroup>
            <thead>
              <tr>
                <th scope="col">订单号 / 状态</th>
                <th scope="col">桩 / 枪口</th>
                <th scope="col">充电起止时间</th>
                <th scope="col">电量 / 金额</th>
                <th scope="col">补传</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="order in store.orderPage.items" :key="rowKey(order)" :data-order-id="order.orderId">
                <th scope="row" class="order-id-cell">
                  <div class="order-id">{{ order.orderId }}</div>
                  <div class="order-state">
                    <ElTag :type="tags[order.status]" disable-transitions>{{ labels[order.status] }}</ElTag>
                    <ElPopover v-if="order.protocolFamily === 'V16'" trigger="click" placement="bottom-start" :width="206" title="启动快照">
                      <div class="order-snapshot">
                        <span>模型 <b>{{ order.modelCode }}</b></span>
                        <span>时钟偏移 <b>{{ order.clockOffsetMs }}</b> ms</span>
                        <span>重试 <b>{{ order.retryCount }}</b> 次</span>
                      </div>
                      <template #reference><ElButton link type="primary" aria-label="查看启动快照">快照</ElButton></template>
                    </ElPopover>
                  </div>
                </th>
                <td>
                  <div class="order-pile-name">{{ order.pileName || order.pileCode }}</div>
                  <div v-if="order.pileName" class="order-secondary">{{ order.pileCode }}</div>
                  <div class="order-secondary">{{ order.gunName || deviceLabel(order) }} {{ order.gunCode }}</div>
                </td>
                <td>
                  <div class="order-time"><span>开始</span> <time>{{ timeText(order.startAt) }}</time></div>
                  <div class="order-time"><span>结束</span> <time>{{ timeText(order.endAt) }}</time></div>
                </td>
                <td>
                  <div class="order-amount">{{ order.energyKwh }} <span class="order-secondary">kWh</span></div>
                  <div class="order-amount">{{ order.amountYuan }} <span class="order-secondary">元</span></div>
                </td>
                <td class="order-action">
                  <ElButton
                    :disabled="busy || Boolean(order.resendDisabledReason)"
                    :loading="sending && resendTarget && rowKey(resendTarget) === rowKey(order)"
                    @click="resend(order)"
                  >
                    补传
                  </ElButton>
                  <span v-if="order.resendDisabledReason" class="order-secondary order-resend-hint">{{ order.resendDisabledReason }}</span>
                </td>
              </tr>
            </tbody>
          </table>
          <ElEmpty v-else :image-size="48" :description="emptyDescription" />
        </div>

        <footer class="order-footer">
          <span>共 {{ store.orderPage.total }} 条</span>
          <div class="order-pagination" aria-label="订单分页">
            <ElButton :disabled="busy || store.orderPage.page <= 1" @click="loadPage(store.orderPage.page - 1)">上一页</ElButton>
            <span>第 {{ store.orderPage.page }} / {{ pageCount }} 页</span>
            <ElButton :disabled="busy || store.orderPage.page >= pageCount" @click="loadPage(store.orderPage.page + 1)">下一页</ElButton>
          </div>
        </footer>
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

.order-panel { display: flex; min-width: 0; min-height: 0; flex: 1; flex-direction: column; padding: 0; }
.order-toolbar, .order-footer, .order-pagination { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.order-toolbar, .order-footer { flex: none; padding: 9px 14px; }
.order-toolbar svg { margin-right: 5px; }
.order-footer { border-top: 1px solid var(--color-border); color: var(--text-secondary); font-size: 13px; }

.order-filters {
  display: grid;
  flex: none;
  gap: 10px;
  padding: 12px 14px;
  border-block: 1px solid var(--color-border);
  background: var(--surface-muted);
  --el-text-color-placeholder: var(--text-secondary);
}

.order-basic-filters, .order-time-filters, .order-filter-field { display: grid; min-width: 0; }
.order-basic-filters { grid-template-columns: minmax(0, 1.55fr) minmax(0, 1.1fr) repeat(2, minmax(0, .85fr)); gap: 8px; }
.order-time-filters { flex: 1 1 366px; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.order-filter-field { gap: 4px; }
.order-filter-field label { color: var(--text-secondary); font-size: 13px; font-weight: 600; }
.order-filter-field :deep(.el-select), .order-filter-field :deep(.el-date-editor) { width: 100%; }
.order-filter-bottom, .order-filter-actions, .order-buttons { display: flex; flex-wrap: wrap; gap: 8px; }
.order-filter-bottom { align-items: flex-end; }
.order-filter-actions { flex: 1 0 auto; align-items: center; justify-content: space-between; }
.order-filter-actions :deep(.el-checkbox) { margin: 0; }
.order-buttons :deep(.el-button + .el-button) { margin-left: 0; }
.order-feedback { margin: 0; padding: 8px 14px; border-bottom: 1px solid var(--border-quiet); color: var(--text-workspace); font-size: 13px; }
.order-feedback.is-error { color: var(--text-danger); }

.order-results { min-width: 0; min-height: 0; flex: 1; overflow: auto; overscroll-behavior: contain; }
.order-results:focus-visible { outline: 2px solid var(--accent-outline); outline-offset: -2px; }
.order-table { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; font-variant-numeric: tabular-nums; }
.order-column-location { width: 19%; }
.order-column-time { width: 24%; }
.order-column-amount { width: 13%; }
.order-column-action { width: 130px; }
.order-table :is(th, td) { padding: 10px; border-bottom: 1px solid var(--border-quiet); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
.order-table thead th { position: sticky; z-index: 1; top: 0; background: var(--surface-muted); color: var(--text-secondary); font-size: 13px; font-weight: 600; }
.order-table tbody tr:nth-child(even) { background: #fafcfe; }
.order-table tbody tr:hover { background: var(--surface-selected); }
.order-id { font-size: 14px; font-weight: 650; line-height: 1.4; }
.order-state { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 5px; }
.order-state :deep(.el-tag) { height: 24px; }
.order-state :deep(.el-button) { height: 24px; margin: 0; font-size: 12px; }
.order-pile-name { font-weight: 600; }
.order-secondary { color: var(--text-secondary); font-size: 12px; line-height: 1.35; }
.order-pile-name, .order-amount { line-height: 1.45; }
.order-time { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 5px; font-size: 13px; line-height: 1.4; }
.order-time + .order-time, .order-amount + .order-amount { margin-top: 3px; }
.order-time span { color: var(--text-secondary); font-size: 12px; }
.order-time time { font-variant-numeric: tabular-nums; }
.order-resend-hint { display: block; margin-top: 4px; }
.order-snapshot { display: grid; gap: 4px; font-size: 13px; }

@container order-center (max-width: 760px) {
  .order-column-location { width: 108px; }
  .order-column-time { width: 146px; }
  .order-column-amount { width: 82px; }
  .order-column-action { width: 88px; }
  .order-table :is(th, td) { padding-inline: 7px; }
}
</style>
