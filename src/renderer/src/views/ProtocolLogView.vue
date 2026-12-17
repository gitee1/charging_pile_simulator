<script setup lang="ts">
import { computed, onMounted, reactive, ref, useTemplateRef } from 'vue'
import { Download, Pause, Play, RefreshCw, Search } from '@lucide/vue'
import { ElButton, ElConfigProvider, ElDatePicker, ElInput, ElOption, ElSelect } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import ExportDialog from '../components/ExportDialog.vue'
import ProtocolLogTable from '../components/ProtocolLogTable.vue'
import { getLogsStore, type LogFilters, type LogsStore } from '../stores/logs'

const props = defineProps<{ store?: LogsStore }>()
const store = props.store ?? getLogsStore()
const exportOpen = ref(false)
const logViewport = useTemplateRef('logViewport')
const filterError = ref('')
const dateFields = [
  { key: 'from', label: '开始时间', defaultTime: new Date(2000, 0, 1) },
  { key: 'to', label: '结束时间', defaultTime: new Date(2000, 0, 1, 23, 59, 59) },
] as const

function makeDraft(filters: LogFilters = {}) {
  return {
    keyword: filters.keyword ?? '',
    pileId: filters.pileId ?? '',
    gunId: filters.gunId ?? '',
    type: filters.type === undefined ? '' : `0x${filters.type.toString(16).toUpperCase().padStart(2, '0')}`,
    direction: filters.direction,
    error: filters.error,
    from: filters.from === undefined ? null : new Date(filters.from),
    to: filters.to === undefined ? null : new Date(filters.to),
  }
}
const draft = reactive(makeDraft(store.filters))
const hasFilters = computed(() => Object.keys(store.filters).length > 0)
const emptyDescription = computed(() => {
  if (store.busy) return '正在加载日志…'
  return hasFilters.value ? '未找到符合条件的日志' : '暂无协议日志'
})

async function refreshLogs(filters?: LogFilters) {
  if (store.busy) return
  filterError.value = ''
  if (await store.refresh(filters)) {
    if (logViewport.value) logViewport.value.scrollTop = 0
  }
}

function searchLogs() {
  if (store.busy) return
  const pileId = draft.pileId.trim()
  const gunId = draft.gunId.trim()
  const frameType = draft.type.trim()
  const type = frameType ? Number(frameType) : undefined
  const startTime = draft.from?.getTime()
  const from = startTime === undefined ? undefined : Math.floor(startTime / 1000) * 1000
  const endTime = draft.to?.getTime()
  // Include the full last second shown by the picker.
  const to = endTime === undefined ? undefined : Math.floor(endTime / 1000) * 1000 + 999

  if (pileId && !/^(?:\d{14}|\d{16})$/.test(pileId)) {
    filterError.value = '请输入 14 位或 16 位数字桩号。'
    return
  }
  if (gunId && !/^\d{2}$/.test(gunId)) {
    filterError.value = '请输入 2 位数字枪号，例如 01。'
    return
  }
  if (type !== undefined && (!/^(?:0x[\da-f]{1,2}|\d+)$/i.test(frameType) || type > 255)) {
    filterError.value = '帧类型请输入 0x00 到 0xFF，或 0 到 255。'
    return
  }
  if ([from, to].some((time) => time !== undefined && (!Number.isSafeInteger(time) || time < 0))) {
    filterError.value = '请选择有效的日期和时间。'
    return
  }
  if (from !== undefined && to !== undefined && from > to) {
    filterError.value = '开始时间不能晚于结束时间。'
    return
  }

  return refreshLogs({ pileId, gunId, type, from, to, direction: draft.direction, error: draft.error, keyword: draft.keyword.trim() })
}

function resetFilters() {
  if (store.busy) return
  Object.assign(draft, makeDraft())
  return refreshLogs({})
}

function toggle() {
  if (store.paused) return store.resume()
  store.pause()
}

onMounted(() => { void refreshLogs() })
</script>

<template>
  <section
    class="protocol-view"
    data-view="protocol"
    data-fullscreen-log
  >
    <header class="page-header">
      <div>
        <h1>协议日志</h1>
        <p>{{ store.rolledFileCount }} 个滚动文件 · {{ store.malformedCount }} 条损坏记录</p>
      </div>
      <div class="header-actions">
        <ElButton
          :disabled="store.busy"
          @click="toggle"
        >
          <component
            :is="store.paused ? Play : Pause"
            :size="16"
            aria-hidden="true"
          />
          {{ store.paused ? `继续（${store.backlogCount}）` : '暂停滚动' }}
        </ElButton>
        <ElButton
          :disabled="store.busy"
          @click="refreshLogs()"
        >
          <RefreshCw
            :size="16"
            aria-hidden="true"
          />刷新
        </ElButton>
        <ElButton
          :disabled="store.busy"
          @click="exportOpen = true"
        >
          <Download
            :size="16"
            aria-hidden="true"
          />导出
        </ElButton>
      </div>
    </header>

    <form
      class="log-filters"
      role="search"
      aria-label="搜索协议日志"
      @submit.prevent="searchLogs"
    >
      <div class="search-row">
        <div
          class="filter-field"
          data-log-filter="keyword"
        >
          <label for="log-keyword">关键词</label>
          <ElInput
            id="log-keyword"
            v-model="draft.keyword"
            placeholder="输入摘要、HEX 等关键词"
            clearable
            :maxlength="128"
          >
            <template #prefix>
              <Search
                :size="16"
                aria-hidden="true"
              />
            </template>
          </ElInput>
        </div>
        <div class="search-actions">
          <ElButton
            type="primary"
            native-type="submit"
            :loading="store.busy"
          >
            搜索
          </ElButton>
          <ElButton
            :disabled="store.busy"
            @click="resetFilters"
          >
            重置
          </ElButton>
        </div>
      </div>

      <div class="filter-groups">
        <div class="basic-filters">
          <div
            class="filter-field"
            data-log-filter="pileId"
          >
            <label for="log-pile">桩号</label>
            <ElInput
              id="log-pile"
              v-model="draft.pileId"
              placeholder="输入完整桩号"
              inputmode="numeric"
              clearable
            />
          </div>
          <div
            class="filter-field"
            data-log-filter="gunId"
          >
            <label for="log-gun">枪号</label>
            <ElInput
              id="log-gun"
              v-model="draft.gunId"
              placeholder="如 01"
              inputmode="numeric"
              clearable
            />
          </div>
          <div
            class="filter-field"
            data-log-filter="type"
          >
            <label for="log-type">帧类型</label>
            <ElInput
              id="log-type"
              v-model="draft.type"
              placeholder="如 0x31"
              clearable
            />
          </div>
          <div
            class="filter-field"
            data-log-filter="direction"
          >
            <label for="log-direction">方向</label>
            <ElSelect
              id="log-direction"
              v-model="draft.direction"
              placeholder="全部"
              clearable
            >
              <ElOption
                label="接收 IN"
                value="in"
              />
              <ElOption
                label="发送 OUT"
                value="out"
              />
            </ElSelect>
          </div>
          <div
            class="filter-field"
            data-log-filter="error"
          >
            <label for="log-status">日志状态</label>
            <ElSelect
              id="log-status"
              v-model="draft.error"
              placeholder="全部"
              clearable
            >
              <ElOption
                label="仅错误"
                :value="true"
              />
              <ElOption
                label="仅正常"
                :value="false"
              />
            </ElSelect>
          </div>
        </div>
        <ElConfigProvider :locale="zhCn">
          <div class="time-filters">
            <div
              v-for="field in dateFields"
              :key="field.key"
              class="filter-field"
              :data-log-filter="field.key"
            >
              <label :for="`log-${field.key}`">{{ field.label }}</label>
              <ElDatePicker
                :id="`log-${field.key}`"
                v-model="draft[field.key]"
                type="datetime"
                format="YYYY-MM-DD HH:mm:ss"
                :placeholder="`选择${field.label}`"
                :default-time="field.defaultTime"
              />
            </div>
          </div>
        </ElConfigProvider>
      </div>
      <p
        v-if="filterError || store.error"
        class="query-error"
        role="alert"
      >
        {{ filterError || store.error }}
      </p>
    </form>

    <div
      ref="logViewport"
      class="log-viewport"
      role="region"
      aria-label="协议日志列表"
      :aria-busy="store.busy"
      tabindex="0"
    >
      <ProtocolLogTable
        :store="store"
        :empty-description="emptyDescription"
      />
    </div>
    <footer class="results-footer">
      <span>已显示 {{ store.entries.length }} 条日志<span v-if="hasFilters"> · 点击刷新更新筛选结果</span></span>
      <ElButton
        :disabled="store.busy || !store.nextCursor"
        @click="store.loadMore"
      >
        加载更多
      </ElButton>
    </footer>
    <ExportDialog
      v-model="exportOpen"
      :store="store"
    />
  </section>
</template>

<style scoped>
.protocol-view {
  container: protocol-log / inline-size;
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  gap: 12px;
  color: var(--text-workspace);
}
.page-header, .results-footer {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.page-header { flex-wrap: wrap; }
h1 { margin: 0; font-size: 22px; font-weight: 650; line-height: 1.35; }
.page-header p, .results-footer { color: var(--text-secondary); font-size: 13px; }
.page-header p { margin: 3px 0 0; }
.header-actions, .search-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.header-actions :deep(.el-button + .el-button), .search-actions :deep(.el-button + .el-button) { margin-left: 0; }
.header-actions svg { margin-right: 5px; }
.protocol-view :deep(.el-button) { font-size: 14px; }
.log-filters {
  --el-text-color-placeholder: var(--text-secondary);
  display: grid;
  flex: none;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--surface-muted);
}
.search-row {
  display: grid;
  width: min(100%, 560px);
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 8px;
}
.search-row :deep(.el-input) { --el-component-size: 36px; }
.search-actions :deep(.el-button) { height: 36px; }
.search-actions :deep(.el-button--primary) {
  --el-button-bg-color: var(--accent-workspace);
  --el-button-border-color: var(--accent-workspace);
  --el-button-hover-bg-color: #2c6bc9;
  --el-button-hover-border-color: #2c6bc9;
}
.filter-groups { display: flex; flex-wrap: wrap; gap: 10px; }
.basic-filters, .time-filters {
  display: grid;
  min-width: 0;
  gap: 10px;
}
.basic-filters {
  flex: 1.2 1 536px;
  grid-template-columns: minmax(158px, 1.55fr) minmax(60px, .65fr) minmax(94px, 1fr) minmax(104px, 1fr) minmax(80px, 1fr);
}
.time-filters { flex: 1 1 426px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.filter-field { display: grid; min-width: 0; gap: 5px; }
.filter-field label { color: var(--text-secondary); font-size: 13px; font-weight: 600; line-height: 18px; }
.filter-field :deep(.el-select), .filter-field :deep(.el-date-editor) { width: 100%; }
.filter-field :deep(.el-input__wrapper), .filter-field :deep(.el-select__wrapper) { font-size: 14px; }
.query-error { margin: 0; color: var(--text-danger); font-size: 13px; }
.log-viewport {
  min-width: 0;
  min-height: 0;
  flex: 1;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-surface);
}
.log-viewport:focus-visible { outline: 2px solid var(--accent-outline); outline-offset: 2px; }
.results-footer { justify-content: flex-end; }
@container protocol-log (max-width: 561px) {
  .basic-filters { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
</style>
