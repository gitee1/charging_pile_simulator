<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElButton, ElDialog, ElFormItem, ElInput } from 'element-plus'

import type { PileInput } from '../../../core/domain/pile-fields'
import type { PilesStore } from '../stores/piles'

const GUN_NAME_MAX_LENGTH = 40

const props = defineProps<{
  modelValue: boolean
  pileCode: string
  gunCode: string
  gunDisplayName?: string
  piles: PilesStore
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const name = ref('')
const saveError = ref('')
const saving = ref(false)

function validateName(value: string): string {
  return value.trim().length <= GUN_NAME_MAX_LENGTH
    ? ''
    : `枪名称不能超过 ${GUN_NAME_MAX_LENGTH} 个字符`
}

function reset() {
  name.value = props.gunDisplayName ?? ''
  saveError.value = ''
}

watch(() => props.modelValue, (open) => {
  if (open) reset()
  else saveError.value = ''
})

function currentNames(): Record<string, string> {
  const pile = props.piles.piles.find((candidate) => candidate.pileCode === props.pileCode)
  const value = pile?.config.gunDisplayNames
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter(([key, item]) => /^\d{2}$/.test(key) && typeof item === 'string'),
  )
}

async function save() {
  const normalized = name.value.trim()
  saveError.value = validateName(normalized)
  if (saveError.value) return

  const names = currentNames()
  if (normalized) names[props.gunCode] = normalized
  else delete names[props.gunCode]

  saving.value = true
  try {
    const result = await props.piles.updatePile(props.pileCode, { gunDisplayNames: names } as Partial<PileInput>)
    if (result === null) {
      saveError.value = props.piles.error || '枪名称保存失败，请稍后重试'
      return
    }
    emit('update:modelValue', false)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="`设置 ${gunCode} 枪名称`"
    width="420px"
    :teleported="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <ElFormItem
      label="枪名称"
      :error="saveError"
    >
      <ElInput
        v-model="name"
        aria-label="枪名称"
        clearable
        :maxlength="GUN_NAME_MAX_LENGTH"
        placeholder="例如：一号快充枪"
        @keyup.enter="save"
      />
      <p class="field-hint">
        名称仅用于页面识别，不会改变协议枪号；清空后将恢复默认名称。
      </p>
    </ElFormItem>
    <template #footer>
      <ElButton @click="emit('update:modelValue', false)">
        取消
      </ElButton><ElButton
        type="primary"
        data-testid="gun-name-save"
        :loading="saving"
        @click="save"
      >
        保存名称
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.field-hint{margin:5px 0 0;color:var(--color-muted);font-size:12px;line-height:1.4}
</style>