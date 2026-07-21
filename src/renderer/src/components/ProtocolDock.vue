<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { Pause, Play, Maximize2 } from '@lucide/vue'
import { ElButton, ElBadge } from 'element-plus'
import ProtocolLogTable from './ProtocolLogTable.vue'
import { getLogsStore, type LogsStore } from '../stores/logs'
const props = defineProps<{ store?: LogsStore }>()
const store = props.store ?? getLogsStore()
const toggle = () => store.paused ? store.resume() : (store.pause(), Promise.resolve(true))
onMounted(() => { void store.startLive(); if (!store.entries.length) void store.refresh() })
onBeforeUnmount(() => { void store.stopLive() })
</script>

<template>
  <div class="protocol-dock">
    <strong>协议日志</strong><ProtocolLogTable
      :store="store"
      compact
    /><ElBadge
      :value="store.backlogCount"
      :hidden="!store.backlogCount"
    >
      <ElButton
        circle
        text
        :aria-label="store.paused ? '继续日志滚动' : '暂停日志滚动'"
        @click="toggle"
      >
        <Play
          v-if="store.paused"
          :size="15"
        /><Pause
          v-else
          :size="15"
        />
      </ElButton>
    </ElBadge><a
      href="#/protocol"
      aria-label="打开完整协议日志"
    ><Maximize2 :size="15" /></a>
  </div>
</template>

<style scoped>
.protocol-dock{display:grid;width:100%;grid-template-columns:70px minmax(0,1fr) 36px 28px;align-items:center;gap:8px}.protocol-dock strong{font-size:11px}.protocol-dock a{display:grid;color:var(--color-muted);place-items:center}.protocol-dock :deep(.el-button){width:28px;height:28px}
</style>
