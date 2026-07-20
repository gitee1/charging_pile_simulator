<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { Download, Pause, Play, RefreshCw } from '@lucide/vue'
import { ElButton, ElInput, ElInputNumber, ElOption, ElSelect } from 'element-plus'
import ExportDialog from '../components/ExportDialog.vue'
import ProtocolLogTable from '../components/ProtocolLogTable.vue'
import { getLogsStore, type LogFilters, type LogsStore } from '../stores/logs'
const props = defineProps<{ store?: LogsStore }>()
const store = props.store ?? getLogsStore()
const filters = reactive<LogFilters>({})
const exportOpen = ref(false)
const apply = () => { store.setFilters(filters); return store.refresh() }
const toggle = () => store.paused ? store.resume() : (store.pause(), Promise.resolve(true))
onMounted(() => { void store.refresh() })
</script>

<template>
  <section
    class="protocol-view"
    data-view="protocol"
    data-fullscreen-log
  >
    <header>
      <div><h1>协议日志</h1><span>{{ store.rolledFileCount }} 个滚动文件 · {{ store.malformedCount }} 条损坏记录</span></div><div>
        <ElButton @click="toggle">
          <Play
            v-if="store.paused"
            :size="15"
          /><Pause
            v-else
            :size="15"
          />{{ store.paused ? `继续（${store.backlogCount}）` : '暂停滚动' }}
        </ElButton><ElButton @click="apply">
          <RefreshCw :size="15" />刷新
        </ElButton><ElButton
          type="primary"
          @click="exportOpen = true"
        >
          <Download :size="15" />导出
        </ElButton>
      </div>
    </header>
    <div class="filters">
      <label data-log-filter="pileId">桩号<ElInput
        v-model="filters.pileId"
        clearable
      /></label><label data-log-filter="gunId">枪号<ElInput
        v-model="filters.gunId"
        clearable
      /></label><label data-log-filter="type">类型<ElInputNumber
        v-model="filters.type"
        :min="0"
        :max="255"
      /></label><label data-log-filter="direction">方向<ElSelect
        v-model="filters.direction"
        clearable
      ><ElOption
        label="上行"
        value="in"
      /><ElOption
        label="下行"
        value="out"
      /></ElSelect></label><label data-log-filter="error">错误<ElSelect
        v-model="filters.error"
        clearable
      ><ElOption
        label="仅错误"
        :value="true"
      /><ElOption
        label="仅正常"
        :value="false"
      /></ElSelect></label><label data-log-filter="from">开始时间戳<ElInputNumber
        v-model="filters.from"
        :min="0"
      /></label><label data-log-filter="to">结束时间戳<ElInputNumber
        v-model="filters.to"
        :min="0"
      /></label><label data-log-filter="keyword">关键词<ElInput
        v-model="filters.keyword"
        clearable
        @keyup.enter="apply"
      /></label>
    </div>
    <main><ProtocolLogTable :store="store" /></main>
    <footer>
      <span v-if="store.error">{{ store.error }}</span><ElButton
        :disabled="!store.nextCursor"
        :loading="store.busy"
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
.protocol-view{display:flex;height:100%;min-height:0;flex-direction:column}header,header>div,footer{display:flex;align-items:center}header{justify-content:space-between;gap:12px;padding-bottom:10px}header>div:first-child{align-items:baseline;gap:9px}h1{margin:0;font-size:16px}header span,footer{color:var(--color-muted);font-size:10px}.filters{display:grid;grid-template-columns:1.5fr .65fr .75fr .85fr .85fr 1fr 1fr 1.2fr;gap:7px;padding:10px;border-top:1px solid var(--color-border);border-bottom:1px solid var(--color-border);background:#f7f9fc}.filters label{display:grid;gap:4px;color:var(--color-muted);font-size:9px}.filters :deep(.el-input-number),.filters :deep(.el-select){width:100%}main{min-height:0;flex:1;overflow:auto}footer{justify-content:flex-end;gap:10px;padding-top:8px}header :deep(svg){margin-right:4px}
</style>
