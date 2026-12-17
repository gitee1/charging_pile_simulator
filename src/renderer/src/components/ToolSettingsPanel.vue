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
  <section class="tool-settings workspace-card">
    <div class="workspace-card__heading">
      <h2 class="workspace-card__title">模拟器工具设置</h2>
    </div>
    <div class="setting-row">
      <div class="setting-info">
        <span class="setting-icon"><Clock3 :size="18" aria-hidden="true" /></span>
        <div>
          <label for="test-clock-offset">测试时钟偏移</label>
          <p>持续生效，直到手动恢复；当前订单仍使用启动时快照</p>
        </div>
      </div>
      <div class="setting-actions">
        <ElInputNumber
          id="test-clock-offset"
          v-model="clockOffset"
          :min="-31536000000"
          :max="31536000000"
          :step="60000"
          controls-position="right"
        />
        <span>ms</span>
        <ElButton type="primary" aria-label="保存测试时钟偏移" @click="store.updateClockOffset(clockOffset)">
          保存
        </ElButton>
      </div>
    </div>
    <div class="setting-row">
      <div class="setting-info">
        <span class="setting-icon"><Database :size="18" aria-hidden="true" /></span>
        <div>
          <label for="log-retention-days">日志保留天数</label>
          <p>滚动文件 {{ store.toolSettings.rolledFileCount }} 个 · 下次清理 {{ store.toolSettings.nextCleanupAt ? readableTime(store.toolSettings.nextCleanupAt) : '--' }}</p>
        </div>
      </div>
      <div class="setting-actions">
        <ElInputNumber
          id="log-retention-days"
          v-model="retention"
          :min="1"
          :max="365"
          controls-position="right"
        />
        <span>天</span>
        <ElButton type="primary" aria-label="保存日志保留天数" @click="store.updateRetention(retention)">
          保存
        </ElButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.setting-row, .setting-info, .setting-actions { display: flex; align-items: center; }
.setting-row {
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px 16px;
  padding-block: 14px;
  border-top: 1px solid var(--border-quiet);
}

.setting-row:last-child { padding-bottom: 0; }
.setting-info { min-width: 0; flex: 1 1 240px; gap: 10px; }
.setting-icon {
  display: grid;
  width: 36px;
  height: 36px;
  flex: none;
  place-items: center;
  border-radius: 7px;
  background: var(--surface-selected);
  color: var(--accent-workspace);
}

.setting-info label { font-size: 14px; font-weight: 650; }
.setting-info p { margin: 4px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.5; }
.setting-actions { gap: 8px; }
.setting-actions > span { min-width: 20px; color: var(--text-secondary); font-size: 13px; }
.setting-actions :deep(.el-input-number) { width: 156px; }
.setting-actions :deep(.el-button) { min-height: 34px; margin: 0; }
</style>
