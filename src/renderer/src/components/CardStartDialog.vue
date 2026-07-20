<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElButton, ElDialog, ElFormItem, ElInput } from 'element-plus'
import type { GunsStore } from '../stores/guns'

const props = defineProps<{ modelValue: boolean; pileCode: string; gunCode: string; store: GunsStore }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const card = ref('')
const error = ref('')
watch(() => props.modelValue, (open) => { if (open) { card.value = ''; error.value = '' } })
async function submit() {
  const normalized = card.value.trim().toUpperCase()
  if (!/^[0-9A-F]{16}$/.test(normalized)) { error.value = '物理卡号必须是 16 位 HEX'; return }
  error.value = ''
  if (await props.store.startByCard(props.pileCode, props.gunCode, normalized)) emit('update:modelValue', false)
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    title="在线刷卡启动"
    width="420px"
    :teleported="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <ElFormItem
      label="物理卡号"
      :error="error"
    >
      <ElInput
        v-model="card"
        aria-label="物理卡号"
        maxlength="16"
        placeholder="16 位 HEX，例如 00112233445566AA"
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
        data-testid="card-start-submit"
        :loading="store.busy"
        @click="submit"
      >
        发送鉴权
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>.field-error{width:100%;margin:4px 0 0;color:var(--el-color-danger);font-size:12px;line-height:1.4}</style>
