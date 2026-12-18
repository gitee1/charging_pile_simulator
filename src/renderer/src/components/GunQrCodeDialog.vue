<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { QrCode } from '@lucide/vue'
import QRCode from 'qrcode'
import { ElButton, ElDialog, ElFormItem, ElInput, ElRadioButton, ElRadioGroup, ElTag } from 'element-plus'

import { isHttpQrCodeLink, QR_CODE_LINK_MAX_LENGTH, type PlatformGunQrCode } from '../../../shared/qr-code'
import type { PileInput } from '../../../core/domain/pile-fields'
import { readableTime } from '../stores/details'
import type { PilesStore } from '../stores/piles'

const props = defineProps<{
  modelValue: boolean
  pileCode: string
  gunCode: string
  qrCodeLink?: string
  platformQrCode?: PlatformGunQrCode
  piles: PilesStore
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const source = ref<'platform' | 'local'>('local')
const link = ref('')
const preview = ref('')
const previewError = ref('')
const saveError = ref('')
const saving = ref(false)
const shownPlatformQr = computed(() => source.value === 'platform' ? props.platformQrCode : undefined)
const previewLink = computed(() => shownPlatformQr.value?.link ?? link.value.trim())
let previewVersion = 0

function validateLink(value: string): string {
  if (!value) return ''
  if (value.length > QR_CODE_LINK_MAX_LENGTH) return `二维码链接最多 ${QR_CODE_LINK_MAX_LENGTH} 个字符`
  return isHttpQrCodeLink(value) ? '' : '二维码链接必须是有效的 HTTP/HTTPS 地址'
}

async function updatePreview(value: string) {
  const version = ++previewVersion
  preview.value = ''
  previewError.value = validateLink(value)
  if (!value || previewError.value) return
  try {
    const dataUrl = await QRCode.toDataURL(value, { errorCorrectionLevel: 'M', margin: 4, width: 220 })
    if (version === previewVersion) preview.value = dataUrl
  } catch {
    if (version === previewVersion) previewError.value = '二维码生成失败'
  }
}

watch(() => props.modelValue, (open) => {
  if (open) {
    link.value = props.qrCodeLink ?? ''
    source.value = props.platformQrCode ? 'platform' : 'local'
  }
  saveError.value = ''
}, { immediate: true })
watch([() => props.modelValue, previewLink], ([open, value]) => { void updatePreview(open ? value : '') }, { immediate: true })

function currentLinks(): Record<string, string> {
  const pile = props.piles.piles.find((candidate) => candidate.pileCode === props.pileCode)
  const value = pile?.config.gunQrCodeLinks
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([key, item]) => /^\d{2}$/.test(key) && typeof item === 'string'))
}

async function save() {
  if (shownPlatformQr.value || saving.value) return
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
    :title="platformQrCode ? `${gunCode} 枪二维码` : `设置 ${gunCode} 枪二维码`"
    width="460px"
    :teleported="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="qr-dialog-content">
      <ElRadioGroup
        v-if="platformQrCode"
        v-model="source"
        aria-label="二维码来源"
      >
        <ElRadioButton value="platform">
          平台下发
        </ElRadioButton>
        <ElRadioButton value="local">
          本地配置
        </ElRadioButton>
      </ElRadioGroup>
      <div
        v-if="shownPlatformQr"
        class="platform-qr-info"
      >
        <div class="platform-qr-meta">
          <ElTag
            size="small"
            type="success"
            disable-transitions
          >
            当前展示
          </ElTag>
          <span>{{ shownPlatformQr.qrType === 0 ? '整桩共用' : '每枪独立' }}</span>
          <time>接收于 {{ readableTime(shownPlatformQr.receivedAt) }}</time>
        </div>
        <ElFormItem
          label="平台二维码链接"
          label-position="top"
        >
          <ElInput
            :model-value="shownPlatformQr.link"
            aria-label="平台二维码链接"
            readonly
          />
        </ElFormItem>
      </div>
      <ElFormItem
        v-else
        label="二维码链接"
        label-position="top"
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
          {{ platformQrCode ? '平台二维码优先展示；本地链接仅作为备用。' : '每把枪独立保存，清空链接即可移除本地二维码。' }}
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
        <div
          v-else
          class="qr-placeholder"
          :class="{ 'is-error': previewError }"
        >
          <QrCode
            :size="26"
            aria-hidden="true"
          />
          <span>{{ previewError || (previewLink ? '正在生成二维码…' : '填写链接后预览二维码') }}</span>
        </div>
      </div>
    </div>
    <template #footer>
      <ElButton @click="emit('update:modelValue', false)">
        {{ shownPlatformQr ? '关闭' : '取消' }}
      </ElButton>
      <ElButton
        v-if="!shownPlatformQr"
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
.qr-dialog-content {
  --el-color-primary: var(--accent-workspace);
  display: grid;
  gap: 14px;
}
.platform-qr-info {
  padding: 12px;
  border: 1px solid var(--border-quiet);
  border-radius: 8px;
  background: var(--surface-muted);
}
.platform-qr-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  margin-bottom: 8px;
  color: var(--text-secondary);
  font-size: 12px;
}
.platform-qr-meta time { font-variant-numeric: tabular-nums; }
.qr-dialog-content :deep(.el-form-item) { margin-bottom: 8px; }
.platform-qr-info :deep(.el-form-item) { margin-bottom: 0; }
.field-hint { margin: 5px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.5; }
.qr-preview {
  display: grid;
  min-height: 240px;
  place-items: center;
  padding: 9px;
  border: 1px solid var(--border-quiet);
  border-radius: 8px;
  background: var(--surface-muted);
}
.qr-preview img { display: block; width: 220px; height: 220px; }
.qr-placeholder { display: grid; justify-items: center; gap: 9px; color: var(--text-secondary); font-size: 13px; }
.qr-placeholder.is-error { color: var(--text-danger); }
</style>
