<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ExternalLink, RefreshCw } from '@lucide/vue'
import { ElButton, ElDialog } from 'element-plus'
import { APP_NAME, APP_VERSION } from '../../../core/app-meta'
import type { DesktopUpdateState, UpdateProblem, UpdateTarget } from '../../../shared/desktop-update'
import appIcon from '../assets/app-icon.svg'

type Action = 'check' | 'download' | 'install' | 'openRelease'
const open = ref(false)
const pending = ref(false)
const actionError = ref('')
const state = shallowRef<DesktopUpdateState>({
  status: 'disabled', target: 'disabled', currentVersion: APP_VERSION, revision: -1,
})
let unsubscribe: (() => void) | undefined

function applyState(next: DesktopUpdateState): void {
  if (next.revision >= state.value.revision) state.value = next
}

onMounted(() => {
  const api = window.desktopUpdates
  if (!api) return
  unsubscribe = api.onState(applyState)
  void api.getState().then(applyState, () => { actionError.value = '无法连接更新服务，请重新打开软件后再试。' })
})
onBeforeUnmount(() => unsubscribe?.())

async function run(action: Action): Promise<void> {
  const api = window.desktopUpdates
  if (pending.value || !api) return
  pending.value = true
  actionError.value = ''
  try { await api[action]() } catch {
    actionError.value = action === 'openRelease' ? '无法打开浏览器，请稍后重试。' : '更新操作未完成，请重试。'
  } finally { pending.value = false }
}

const hasUpdate = computed(() => state.value.status === 'available' || state.value.status === 'ready')
const busy = computed(() => ['checking', 'downloading', 'installing'].includes(state.value.status))
const packageHints: Record<UpdateTarget, string> = {
  'windows-x64-setup': '前往 GitHub 下载 Windows 安装版。',
  'windows-x64-portable': '下载 Windows 便携版，退出软件后替换原文件。',
  'macos-arm64': '下载适用于 Apple 芯片的 DMG，退出软件后替换旧应用。',
  'macos-x64': '下载适用于 Intel 芯片的 DMG，退出软件后替换旧应用。',
  disabled: '',
}
const problems: Record<UpdateProblem, { title: string; detail: string }> = {
  'release-unavailable': { title: '无法访问 GitHub 发布', detail: '没有可访问的正式版本。若仓库为私有，请使用已配置只读令牌的终端启动本软件。' },
  'access-denied': { title: 'GitHub 暂未允许访问', detail: '确认只读令牌有效且有仓库权限；如果触发了访问限流，请稍后重试。' },
  'check-failed': { title: '未能检查更新', detail: '请确认网络能访问 GitHub，然后重试。' },
  'download-failed': { title: '未能下载更新', detail: '请重新检查更新后重试，也可以从 GitHub 发布页下载安装包。' },
  'install-failed': { title: '未能启动安装', detail: '请重新检查更新，或从 GitHub 发布页下载安装包。' },
}

const feedback = computed(() => {
  const update = state.value
  switch (update.status) {
    case 'disabled': return { title: '当前版本不支持检查更新', detail: '请在已打包的 Windows 或 macOS 版本中使用。' }
    case 'checking': return { title: '正在检查更新…', detail: '正在连接 GitHub。' }
    case 'current': return { title: '已是最新版本', detail: 'GitHub 没有比当前版本更新的正式发布。' }
    case 'available': return {
      title: `发现新版本 v${update.release.version}`,
      detail: update.release.canDownload ? '下载不会中断模拟。下载完成后，由你决定何时安装。'
        : update.release.hasPackage ? packageHints[update.target] : '此版本暂未提供适合当前设备的安装包。',
    }
    case 'downloading': return { title: `正在下载 v${update.release.version}`, detail: '可以关闭此窗口，下载会在后台继续。' }
    case 'ready': return { title: `v${update.release.version} 已下载`, detail: '确认后退出模拟器并开始安装。如有设备正在充电，会再次提醒。' }
    case 'installing': return { title: '正在退出并安装…', detail: '正在关闭模拟器，请稍候。' }
    case 'error': return problems[update.problem]
    default: return { title: '检查新版本', detail: '从 GitHub 获取正式发布，不会自动安装。' }
  }
})

const primary = computed<{ label: string; action: Action } | undefined>(() => {
  const update = state.value
  switch (update.status) {
    case 'disabled': return undefined
    case 'checking': return { label: '正在检查', action: 'check' }
    case 'available': return update.release.canDownload ? { label: '下载更新', action: 'download' }
      : { label: update.release.hasPackage ? '前往 GitHub 下载' : '查看 GitHub 发布', action: 'openRelease' }
    case 'downloading': return { label: '正在下载', action: 'download' }
    case 'ready': return { label: '退出并安装', action: 'install' }
    case 'installing': return { label: '正在安装', action: 'install' }
    default: return { label: '检查更新', action: 'check' }
  }
})
</script>

<template>
  <button
    class="update-trigger"
    type="button"
    aria-haspopup="dialog"
    @click="open = true"
  >
    <RefreshCw
      :size="15"
      aria-hidden="true"
    />
    <span class="update-trigger__label">软件更新<span class="update-trigger__version">v{{ state.currentVersion }}</span></span>
    <span
      v-if="hasUpdate"
      class="update-trigger__dot"
    ><span class="visually-hidden">有更新</span></span>
  </button>

  <ElDialog
    v-model="open"
    title="软件更新"
    width="min(480px, calc(100vw - 32px))"
    append-to-body
  >
    <div class="update-product">
      <img
        :src="appIcon"
        alt=""
        width="48"
        height="48"
      >
      <div>
        <strong>{{ APP_NAME }}</strong>
        <p>当前版本 <span>v{{ state.currentVersion }}</span></p>
      </div>
    </div>

    <section
      class="update-panel"
      :data-status="state.status"
    >
      <div role="status">
        <p class="update-panel__title">
          {{ feedback.title }}
        </p>
        <p class="update-panel__body">
          {{ feedback.detail }}
        </p>
      </div>
      <div
        v-if="state.status === 'downloading'"
        class="update-progress"
      >
        <progress
          :value="state.percent ?? undefined"
          max="100"
          aria-label="更新下载进度"
        />
        <span v-if="state.percent !== null">{{ state.percent }}%</span>
      </div>
    </section>
    <p
      v-if="actionError"
      role="alert"
      class="update-action-error"
    >
      {{ actionError }}
    </p>

    <template #footer>
      <div class="update-footer">
        <ElButton
          v-if="state.target !== 'disabled' && primary?.action !== 'openRelease'"
          link
          type="primary"
          :disabled="pending || busy"
          @click="run('openRelease')"
        >
          GitHub 发布页 <ExternalLink
            :size="14"
            aria-hidden="true"
          />
        </ElButton>
        <div class="update-footer__actions">
          <ElButton @click="open = false">
            关闭
          </ElButton>
          <ElButton
            v-if="primary"
            type="primary"
            :loading="pending || busy"
            @click="run(primary.action)"
          >
            {{ primary.label }}
          </ElButton>
        </div>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.update-trigger {
  display: flex;
  width: 100%;
  min-height: 46px;
  gap: 8px;
  align-items: center;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.update-trigger:hover { background: #243e57; color: #fff; }
.update-trigger:focus-visible { outline: 2px solid #b9deff; outline-offset: 2px; }
.update-trigger svg { flex: none; }
.update-trigger__label { color: #f5f9ff; font-size: 13px; line-height: 1.4; }
.update-trigger__version { display: block; color: #c6d6e5; font-size: 11px; font-variant-numeric: tabular-nums; }
.update-trigger__dot { width: 7px; height: 7px; margin-left: auto; border-radius: 50%; background: #72e2d7; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.update-product { display: flex; gap: 10px; align-items: center; margin-bottom: 14px; color: var(--text-workspace); }
.update-product img { display: block; flex: none; }
.update-product strong { display: block; font-size: 16px; }
.update-product p { margin: 4px 0 0; color: var(--text-secondary); }
.update-product p span { font-weight: 600; font-variant-numeric: tabular-nums; }
.update-panel {
  padding: 12px 14px;
  border: 1px solid var(--border-quiet);
  border-radius: 7px;
  background: var(--surface-muted);
  color: var(--text-workspace);
  line-height: 1.55;
}
.update-panel[data-status="ready"], .update-panel[data-status="current"] { background: var(--surface-success); }
.update-panel[data-status="error"] { background: var(--surface-warning); }
.update-panel__title { margin: 0; font-size: 14px; font-weight: 650; }
.update-panel__body { margin: 4px 0 0; color: var(--text-secondary); font-size: 13px; }
.update-progress { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; font-variant-numeric: tabular-nums; }
.update-progress progress { flex: 1; accent-color: var(--accent-workspace); }
.update-action-error { margin: 10px 0 0; color: var(--text-danger); }
.update-footer, .update-footer__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.update-footer { justify-content: space-between; text-align: left; }
.update-footer__actions { margin-left: auto; }
.update-footer__actions :deep(.el-button) { margin: 0; }
.update-footer :deep(.el-button svg) { margin-left: 4px; }
</style>
