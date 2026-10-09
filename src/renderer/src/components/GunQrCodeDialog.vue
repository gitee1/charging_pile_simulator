<script setup lang="ts">
import { ref, watch } from 'vue'
import QRCode from 'qrcode'
import { ElButton, ElDialog, ElFormItem, ElInput } from 'element-plus'

import { isHttpQrCodeLink, QR_CODE_LINK_MAX_LENGTH } from '../../../shared/qr-code'
import type { PileInput } from '../../../core/domain/pile-fields'
import type { PilesStore } from '../stores/piles'

const props = defineProps<{
  modelValue: boolean
  pileCode: string
  gunCode: string
  qrCodeLink?: string
  piles: PilesStore
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const link = ref('')
const preview = ref('')
const previewError = ref('')
const saveError = ref('')
const saving = ref(false)
let previewVersion = 0

function validateLink(value: string): string {
  if (!value) return ''
  if (value.length > QR_CODE_LINK_MAX_LENGTH) return `二维码链接最多 ${QR_CODE_LINK_MAX_LENGTH} 个字符`
  return isHttpQrCodeLink(value) ? '' : '二维码链接必须是有效的 HTTP/HTTPS 地址'
}

async function updatePreview() {
  const value = link.value.trim()
  const version = ++previewVersion
  preview.value = ''
  previewError.value = validateLink(value)
  if (!value || previewError.value) return
  try {
    const dataUrl = await QRCode.toDataURL(value, { errorCorrectionLevel: 'M', margin: 2, width: 240 })
    if (version === previewVersion) preview.value = dataUrl
  } catch {
    if (version === previewVersion) previewError.value = '二维码生成失败，请检查链接后重试'
  }
}

function reset() {
  link.value = props.qrCodeLink ?? ''
  saveError.value = ''
  void updatePreview()
}

watch(() => props.modelValue, (open) => {
  if (open) reset()
  else {
    preview.value = ''
    previewError.value = ''
    saveError.value = ''
  }
})
watch(link, () => { if (props.modelValue) void updatePreview() })

function currentLinks(): Record<string, string> {
  const pile = props.piles.piles.find((candidate) => candidate.pileCode === props.pileCode)
  const value = pile?.config.gunQrCodeLinks
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([key, item]) => /^\d{2}$/.test(key) && typeof item === 'string'))
}

async function save() {
  const normalized = link.value.trim()
  saveError.value = validateLink(normalized)
  if (saveError.value) return
  const links = currentLinks()
  if (normalized) links[props.gunCode] = normalized
  else delete links[props.gunCode]
  saving.value = true
  try {
    const result = await props.piles.updatePile(props.pileCode, { gunQrCodeLinks: links } as Partial<PileInput>)
    if (result === null) {
      saveError.value = props.piles.error || '二维码配置保存失败，请稍后重试'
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
    :title="`设置 ${gunCode} 枪二维码`"
    width="460px"
    :teleported="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <ElFormItem
      label="二维码链接"
      :error="saveError || previewError"
    >
      <ElInput
        v-model="link"
        aria-label="二维码链接"
        clearable
        :maxlength="QR_CODE_LINK_MAX_LENGTH"
        placeholder="请输入 HTTP/HTTPS 链接"
        @keyup.enter="save"
      />
      <p class="field-hint">
        每把枪独立保存，清空链接即可移除二维码配置。
      </p>
    </ElFormItem>
    <div
      class="qr-preview"
      data-testid="qr-preview"
    >
      <img
        v-if="preview"
        :src="preview"
        alt="二维码预览"
      >
      <span
        v-else-if="previewError"
        class="qr-placeholder error"
      >{{ previewError }}</span>
      <span
        v-else
        class="qr-placeholder"
      >填写链接后预览二维码</span>
    </div>
    <p
      v-if="saveError && saveError !== previewError"
      class="field-error"
      role="alert"
    >
      {{ saveError }}
    </p>
    <template #footer>
      <ElButton @click="emit('update:modelValue', false)">
        取消
      </ElButton><ElButton
        type="primary"
        data-testid="qr-code-save"
        :loading="saving"
        @click="save"
      >
        保存二维码
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.field-hint{margin:5px 0 0;color:var(--color-muted);font-size:12px;line-height:1.4}.field-error{margin:4px 0 0;color:var(--el-color-danger);font-size:12px;line-height:1.4}.qr-preview{display:flex;min-height:252px;align-items:center;justify-content:center;margin:4px auto 0;padding:6px;border:1px dashed var(--color-border);border-radius:8px;background:#fafcff}.qr-preview img{display:block;width:240px;height:240px;image-rendering:auto}.qr-placeholder{padding:24px;color:var(--color-muted);font-size:12px}.qr-placeholder.error{color:var(--el-color-danger)}
</style>
