<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElButton, ElDialog, ElFormItem, ElInput } from 'element-plus'
import type { GunsStore } from '../stores/guns'

const props = defineProps<{ modelValue: boolean; pileCode: string; gunCode: string; store: GunsStore }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const vin = ref('')
const error = ref('')
watch(() => props.modelValue, (open) => { if (open) { vin.value = ''; error.value = '' } })
async function submit() {
  const normalized = vin.value.trim()
  if (!/^[\x20-\x7e]{17}$/.test(normalized)) { error.value = 'VIN 必须是 17 位可打印 ASCII'; return }
  error.value = ''
  if (await props.store.startByVin(props.pileCode, props.gunCode, normalized)) emit('update:modelValue', false)
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    title="VIN 启动"
    width="420px"
    :teleported="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <ElFormItem
      label="车辆 VIN"
      :error="error"
    >
      <ElInput
        v-model="vin"
        aria-label="车辆 VIN"
        maxlength="17"
        placeholder="17 位车辆 VIN"
        @keyup.enter="submit"
      />
      <p
        v-if="error"
        class="field-error"
        role="alert"
      >
        {{ error }}
      </p>
    </ElFormItem>
    <template #footer>
      <ElButton @click="emit('update:modelValue', false)">
        取消
      </ElButton><ElButton
        type="primary"
        data-testid="vin-start-submit"
        :loading="store.busy"
        @click="submit"
      >
        发送鉴权
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>.field-error{width:100%;margin:4px 0 0;color:var(--el-color-danger);font-size:12px;line-height:1.4}</style>
