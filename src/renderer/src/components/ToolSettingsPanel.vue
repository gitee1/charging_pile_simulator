<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { Clock3, Database } from '@lucide/vue'
import { ElButton, ElInputNumber } from 'element-plus'
import { getDetailsStore, readableTime, type DetailsStore } from '../stores/details'

const props = defineProps<{ store?: DetailsStore }>()
const store = props.store ?? getDetailsStore()
const clockOffset = ref(store.toolSettings.testClockOffsetMs)
const retention = ref(store.toolSettings.retentionDays)
watch(() => store.toolSettings.testClockOffsetMs, (value) => { clockOffset.value = value })
watch(() => store.toolSettings.retentionDays, (value) => { retention.value = value })
onMounted(() => { if (!store.toolSettings.nextCleanupAt) void store.loadToolSettings() })
</script>

<template>
  <section class="tool-settings">
    <h2>模拟器工具设置</h2>
    <div class="setting-row">
      <div><Clock3 :size="17" /><span><strong>测试时钟偏移</strong><small>持续生效，直到手动恢复；当前订单仍使用启动时快照</small></span></div><div>
        <ElInputNumber
          v-model="clockOffset"
          :min="-31536000000"
          :max="31536000000"
          :step="60000"
          controls-position="right"
        /><ElButton
          type="primary"
          @click="store.updateClockOffset(clockOffset)"
        >
          保存
        </ElButton>
      </div>
    </div>
    <div class="setting-row">
      <div><Database :size="17" /><span><strong>日志保留天数</strong><small>滚动文件 {{ store.toolSettings.rolledFileCount }} 个 · 下次清理 {{ store.toolSettings.nextCleanupAt ? readableTime(store.toolSettings.nextCleanupAt) : '--' }}</small></span></div><div>
        <ElInputNumber
          v-model="retention"
          :min="1"
          :max="365"
          controls-position="right"
        /><ElButton
          type="primary"
          @click="store.updateRetention(retention)"
        >
          保存
        </ElButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tool-settings{display:grid;gap:1px;border-top:1px solid var(--color-border)}h2{margin:16px 0 8px;font-size:14px}.setting-row,.setting-row>div,.setting-row span{display:flex}.setting-row{align-items:center;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid var(--color-border)}.setting-row>div{align-items:center;gap:8px}.setting-row span{flex-direction:column;gap:3px}.setting-row strong{font-size:12px}.setting-row small{color:var(--color-muted);font-size:10px}.setting-row :deep(.el-input-number){width:180px}.setting-row :deep(.el-button){margin:0}
</style>
