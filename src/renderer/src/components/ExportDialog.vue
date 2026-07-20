<script setup lang="ts">
import { ref, watch } from 'vue'
import { Download } from '@lucide/vue'
import { ElAlert, ElButton, ElCheckbox, ElDialog, ElRadio, ElRadioGroup } from 'element-plus'
import { getLogsStore, type LogsStore } from '../stores/logs'
const props = defineProps<{ modelValue: boolean; store?: LogsStore }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const store = props.store ?? getLogsStore()
const mode = ref<'' | 'masked' | 'unmasked'>('')
const confirmed = ref(false)
watch(() => props.modelValue, (open) => { if (open) { mode.value = ''; confirmed.value = false } })
async function submit() { if (!mode.value || !confirmed.value) return; if (await store.exportLogs(mode.value === 'masked')) emit('update:modelValue', false) }
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    title="导出协议日志"
    width="460px"
    :teleported="false"
    @close="emit('update:modelValue', false)"
  >
    <ElAlert
      v-if="store.error"
      :title="store.error"
      type="error"
      :closable="false"
      show-icon
    />
    <p>选择导出内容。脱敏导出遇到未知或不完整报文时会拒绝生成文件。</p>
    <ElRadioGroup
      v-model="mode"
      class="export-modes"
    >
      <ElRadio value="masked">
        脱敏日志
      </ElRadio><ElRadio value="unmasked">
        原始日志
      </ElRadio>
    </ElRadioGroup>
    <div data-testid="export-confirm">
      <ElCheckbox v-model="confirmed">
        我已确认导出范围及敏感信息风险
      </ElCheckbox>
    </div>
    <template #footer>
      <ElButton @click="emit('update:modelValue', false)">
        取消
      </ElButton><ElButton
        data-testid="export-submit"
        type="primary"
        :disabled="!mode || !confirmed"
        :loading="store.busy"
        @click="submit"
      >
        <Download :size="15" />导出
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
p{margin:0 0 14px;color:var(--color-muted);font-size:11px;line-height:1.7}.export-modes{display:flex;margin-bottom:14px}.export-modes :deep(.el-radio){flex:1;margin:0;padding:10px;border:1px solid var(--color-border);border-radius:5px}.export-modes :deep(.el-radio+.el-radio){margin-left:8px}
</style>
