<script setup lang="ts">
import { computed } from 'vue'
import { ElEmpty, ElTag } from 'element-plus'
import { getLogsStore, type LogsStore } from '../stores/logs'
const props = defineProps<{ store?: LogsStore; compact?: boolean }>()
const store = props.store ?? getLogsStore()
const visibleEntries = computed(() => props.compact ? store.entries.slice(0, 1) : store.entries)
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
      <span>时间</span><span>桩 / 枪</span><span>方向</span><span>类型</span><span>协议 / 版本</span><span>解析 / CRC</span><span>摘要</span><span>完整 HEX</span>
    </div>
    <div
      v-for="entry in visibleEntries"
      :key="`${entry.timestamp}:${entry.direction}:${entry.sequence}`"
      class="log-row"
      data-log-row
    >
      <time :title="String(entry.timestamp)">{{ entry.displayTime }}</time><span v-if="!compact">{{ entry.pileId || '--' }} / {{ entry.gunId || '--' }}</span><ElTag :type="entry.direction === 'IN' ? 'primary' : 'info'">
        {{ entry.direction || '--' }}
      </ElTag><strong>{{ typeLabel(entry.type) }}</strong><span
        v-if="!compact"
        class="protocol-meta"
      ><strong>{{ protocolFamilyLabel(entry.protocolFamily) }}</strong><small>版本 {{ protocolVersionLabel(entry.protocolVersion) }}</small></span><span
        v-if="!compact"
        :class="{ invalid: entry.error }"
      >{{ entry.parseResult }} · {{ entry.crc }}</span><span class="summary">{{ entry.summary }}</span><code v-if="!compact">{{ entry.hex }}</code>
    </div>
    <span
      v-if="compact && !store.entries.length"
      class="compact-empty"
      data-compact-empty
    >暂无日志</span>
    <ElEmpty
      v-else-if="!store.entries.length"
      :image-size="42"
      description="暂无协议日志"
    />
  </div>
</template>

<style scoped>
.protocol-table{min-width:1040px}.log-head,.log-row{display:grid;grid-template-columns:138px 145px 54px 58px 104px 118px minmax(150px,1fr) minmax(190px,1.3fr);align-items:center;gap:8px;min-height:34px;padding:5px 8px;border-bottom:1px solid var(--color-border);font-size:10px}.log-head{position:sticky;z-index:2;top:0;background:#f7f9fc;color:var(--color-muted)}.log-row time{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.log-row code{overflow:auto;font-family:Consolas,monospace;white-space:nowrap}.summary{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.protocol-meta{display:grid;gap:2px;min-width:0}.protocol-meta strong,.protocol-meta small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.protocol-meta strong{font-weight:600}.protocol-meta small{color:var(--color-muted);font-size:9px}.invalid{color:var(--color-danger)}.compact{min-width:0;width:100%}.compact .log-row{grid-template-columns:52px 52px minmax(0,1fr);min-height:28px;padding:2px 0;border:0}.compact time{display:none}.compact .summary{font-size:10px}.compact-empty{color:var(--color-muted);font-size:10px}
</style>
