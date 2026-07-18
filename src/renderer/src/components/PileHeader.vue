<script setup lang="ts">
import { Download, FileJson, FileSpreadsheet, Play, Plus, Square } from '@lucide/vue'
import { ElButton, ElButtonGroup, ElTooltip } from 'element-plus'

import type { PilesStore } from '../stores/piles'

defineProps<{ store: PilesStore }>()
const emit = defineEmits<{ create: []; import: [format: 'json' | 'csv']; export: [] }>()
</script>

<template>
  <header class="pile-header">
    <div class="title">
      <h1>充电桩操作台</h1><span>配置、连接与运行控制</span>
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
          :disabled="store.selectedPileCodes.length === 0"
          @click="store.batchStartSelected()"
        ><Play :size="16" />批量启动</ElButton></span>
      </ElTooltip>
      <ElTooltip :content="store.batchStopDisabledReason || '停止所有已勾选的运行桩'">
        <span><ElButton
          :disabled="store.selectedPileCodes.length === 0"
          @click="store.batchStopSelected()"
        ><Square :size="16" />批量停止</ElButton></span>
      </ElTooltip>
    </div>
  </header>
</template>

<style scoped>
.pile-header{display:flex;min-height:58px;align-items:center;justify-content:space-between;gap:16px;padding:10px 16px;border-bottom:1px solid var(--color-border);background:var(--color-surface)}.title{display:flex;align-items:baseline;gap:10px}.title h1{margin:0;font-size:18px;letter-spacing:0}.title span{color:var(--color-muted);font-size:12px}.header-actions{display:flex;align-items:center;gap:8px;white-space:nowrap}.header-actions :deep(.el-button svg){margin-right:5px}.header-actions :deep(.el-button[aria-label="导出配置"] svg){margin-right:0}
</style>
