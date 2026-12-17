<script setup lang="ts">
import { Download, FileJson, FileSpreadsheet, Play, Plus, Square } from '@lucide/vue'
import { ElButton, ElButtonGroup, ElTooltip } from 'element-plus'

import type { PilesStore } from '../stores/piles'

withDefaults(defineProps<{ store: PilesStore; title?: string; description?: string }>(), {
  title: '充电桩操作台',
  description: '配置、连接与运行控制',
})
const emit = defineEmits<{ create: []; import: [format: 'json' | 'csv']; export: [] }>()
</script>

<template>
  <header class="pile-header">
    <div class="title">
      <h1>{{ title }}</h1><span>{{ description }}</span>
    </div>
    <div class="header-actions">
      <ElButton
        type="primary"
        :disabled="Boolean(store.createDisabledReason)"
        @click="emit('create')"
      >
        <Plus :size="16" />新建
      </ElButton>
      <ElButtonGroup>
        <ElTooltip content="导入 JSON 配置">
          <ElButton
            aria-label="导入 JSON 配置"
            @click="emit('import', 'json')"
          >
            <FileJson :size="16" />JSON
          </ElButton>
        </ElTooltip>
        <ElTooltip content="导入 CSV 配置">
          <ElButton
            aria-label="导入 CSV 配置"
            @click="emit('import', 'csv')"
          >
            <FileSpreadsheet :size="16" />CSV
          </ElButton>
        </ElTooltip>
        <ElTooltip content="导出脱敏配置">
          <ElButton
            aria-label="导出配置"
            @click="emit('export')"
          >
            <Download :size="16" />
          </ElButton>
        </ElTooltip>
      </ElButtonGroup>
      <ElTooltip :content="store.batchStartDisabledReason || '启动所有已勾选的停止桩'">
        <span><ElButton
          :disabled="store.batchStartEligibleCount === 0"
          @click="store.batchStartSelected()"
        ><Play :size="16" />批量启动</ElButton></span>
      </ElTooltip>
      <ElTooltip :content="store.batchStopDisabledReason || '停止所有已勾选的运行桩'">
        <span><ElButton
          :disabled="store.batchStopEligibleCount === 0"
          @click="store.batchStopSelected()"
        ><Square :size="16" />批量停止</ElButton></span>
      </ElTooltip>
    </div>
  </header>
</template>

<style scoped>
.pile-header {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 15px clamp(14px, 1.35vw, 26px);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.title { display: grid; gap: 3px; }
.title h1 { margin: 0; color: var(--text-workspace); font-size: 22px; line-height: 1.25; }
.title span { color: var(--text-secondary); font-size: 12px; line-height: 1.4; }
.header-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.header-actions :deep(.el-button) { min-height: 34px; }
.header-actions :deep(.el-button:not(.el-button-group .el-button)) { border-radius: 7px; }
.header-actions :deep(.el-button--primary) {
  --el-button-bg-color: var(--accent-workspace);
  --el-button-border-color: var(--accent-workspace);
  --el-button-hover-bg-color: #204e9e;
  --el-button-hover-border-color: #204e9e;
}
.header-actions :deep(.el-button svg) { margin-right: 5px; }
.header-actions :deep(.el-button[aria-label="导出配置"] svg) { margin-right: 0; }
</style>
