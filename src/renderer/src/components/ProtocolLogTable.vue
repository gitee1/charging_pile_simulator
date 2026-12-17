<script setup lang="ts">
import { computed } from 'vue'
import { ElEmpty, ElTag } from 'element-plus'
import { getLogsStore, type LogsStore } from '../stores/logs'

const props = defineProps<{ store?: LogsStore; compact?: boolean; emptyDescription?: string }>()
const store = props.store ?? getLogsStore()
const visibleEntries = computed(() => {
  if (!props.compact) return store.entries
  const entry = store.dockEntry
  return entry ? [entry] : []
})
const typeLabel = (type?: number) => type === undefined ? '--' : `0x${type.toString(16).padStart(2, '0').toUpperCase()}`
const protocolFamilyLabel = (family?: string) => family === 'V16' ? '国标 V1.6' : family === 'TWO_WHEEL' ? '两轮协议' : '--'
const protocolVersionLabel = (version?: number) => version === undefined ? '--' : String(version)
</script>

<template>
  <div
    class="protocol-table"
    :class="{ compact }"
  >
    <div
      v-if="!compact"
      class="log-head"
    >
      <span>时间</span>
      <span>桩 / 枪</span>
      <span>方向</span>
      <span>类型</span>
      <span>协议 / 版本</span>
      <span>解析 / CRC</span>
      <span>摘要</span>
      <span>完整 HEX</span>
    </div>
    <div
      v-for="entry in visibleEntries"
      :key="`${entry.timestamp}:${entry.direction}:${entry.sequence}`"
      class="log-row"
      data-log-row
    >
      <time :title="String(entry.timestamp)">{{ entry.displayTime }}</time>
      <span
        v-if="!compact"
        class="device"
      >{{ entry.pileId || '--' }} / {{ entry.gunId || '--' }}</span>
      <ElTag
        :disable-transitions="!compact"
        :type="entry.direction === 'IN' ? 'primary' : 'info'"
      >
        {{ entry.direction || '--' }}
      </ElTag>
      <strong>{{ typeLabel(entry.type) }}</strong>
      <span
        v-if="!compact"
        class="protocol-meta"
      >
        <strong>{{ protocolFamilyLabel(entry.protocolFamily) }}</strong>
        <small>版本 {{ protocolVersionLabel(entry.protocolVersion) }}</small>
      </span>
      <span
        v-if="!compact"
        class="parse-status"
        :class="{ invalid: entry.error }"
      >{{ entry.parseResult }} · {{ entry.crc }}</span>
      <span
        class="summary"
        :title="compact ? undefined : entry.summary"
      >{{ entry.summary }}</span>
      <code v-if="!compact">{{ entry.hex }}</code>
    </div>
    <span
      v-if="compact && !visibleEntries.length"
      class="compact-empty"
      data-compact-empty
    >暂无日志</span>
    <ElEmpty
      v-else-if="!visibleEntries.length"
      :image-size="42"
      :description="emptyDescription ?? '暂无协议日志'"
    />
  </div>
</template>

<style scoped>
.protocol-table:not(.compact) {
  --log-columns: 151px 166px 49px 49px 96px 102px minmax(106px, 1fr) minmax(184px, 1.55fr);
}
.log-head, .log-row { display: grid; align-items: center; }
.protocol-table:not(.compact) :is(.log-head, .log-row) {
  min-width: 984px;
  grid-template-columns: var(--log-columns);
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-quiet);
}
.log-head {
  position: sticky;
  z-index: 2;
  top: 0;
  min-height: 38px;
  background: var(--surface-muted);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
}
.protocol-table:not(.compact) .log-row {
  min-height: 48px;
  font-size: 14px;
  line-height: 1.35;
}
.protocol-table:not(.compact) .log-row:nth-child(odd) { background: #f8fafc; }
.protocol-table:not(.compact) .log-row:hover { background: var(--surface-selected); }
.protocol-table:not(.compact) :deep(.el-tag) {
  --el-tag-text-color: var(--accent-workspace);
  min-width: 42px;
  justify-self: start;
  font-size: 13px;
}
.protocol-table:not(.compact) :deep(.el-tag--info) { --el-tag-text-color: var(--text-secondary); }
.protocol-table :deep(.el-empty__description p) { color: var(--text-secondary); }
.log-row time, .device { font-variant-numeric: tabular-nums; white-space: nowrap; }
.log-row code {
  max-height: 3lh;
  overflow: auto;
  color: var(--text-secondary);
  font-family: Consolas, 'Courier New', monospace;
  font-size: 14px;
  overflow-wrap: anywhere;
  scrollbar-width: thin;
}
.log-row code:focus-visible { outline: 2px solid var(--accent-outline); }
.parse-status { overflow-wrap: anywhere; }
.summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.protocol-meta { display: grid; min-width: 0; gap: 2px; }
.protocol-meta strong { font-weight: 600; }
.protocol-meta small { color: var(--text-secondary); font-size: 12px; }
.invalid { color: var(--text-danger); }
.compact { width: 100%; min-width: 0; }
.compact .log-row {
  min-height: 28px;
  grid-template-columns: 52px 52px minmax(0, 1fr);
  gap: 8px;
  padding: 2px 0;
  font-size: 10px;
}
.compact time { display: none; }
.compact-empty { color: var(--color-muted); font-size: 10px; }
</style>
