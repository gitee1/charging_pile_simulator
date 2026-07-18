<script setup lang="ts">
import { computed, ref } from 'vue'
import { Copy, Plus, Search, Trash2 } from '@lucide/vue'
import { ElButton, ElCheckbox, ElEmpty, ElInput, ElMessageBox, ElTooltip } from 'element-plus'

import type { PilesStore } from '../stores/piles'

const props = defineProps<{ store: PilesStore }>()
const emit = defineEmits<{ create: []; copy: [pileCode: string, newPileCode: string] }>()
const query = ref('')
const filteredPiles = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return keyword ? props.store.piles.filter((pile) => `${pile.pileCode} ${pile.pileType}`.toLowerCase().includes(keyword)) : props.store.piles
})
const typeLabel = (type: 'AC' | 'DC') => type === 'AC' ? '交流桩' : '直流桩'
const statusLabel = (status: string) => ({ STOPPED: '已停止', RUNNING: '运行中', STARTING: '启动中', STOPPING: '停止中' }[status] ?? status)

async function copy(pileCode: string) {
  try {
    const value = await ElMessageBox.prompt('请输入新的 14 位桩号', '复制充电桩', { inputPattern: /^\d{14}$/, inputErrorMessage: '桩号必须是 14 位数字', confirmButtonText: '复制', cancelButtonText: '取消' })
    emit('copy', pileCode, value.value)
  } catch { /* canceled */ }
}

async function remove(pileCode: string) {
  try {
    await ElMessageBox.confirm(`确定删除充电桩 ${pileCode}？`, '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
    await props.store.deletePile(pileCode)
  } catch { /* canceled */ }
}
</script>

<template>
  <aside
    class="pile-sidebar"
    aria-label="充电桩列表"
  >
    <div class="sidebar-heading">
      <div><strong>充电桩</strong><span>{{ store.piles.length }}/10</span></div>
      <ElTooltip
        :content="store.createDisabledReason || '新建充电桩'"
        placement="top"
      >
        <span><ElButton
          circle
          size="small"
          :disabled="Boolean(store.createDisabledReason)"
          aria-label="新建充电桩"
          @click="emit('create')"
        ><Plus :size="16" /></ElButton></span>
      </ElTooltip>
    </div>
    <div
      class="summary"
      aria-label="连接状态汇总"
    >
      <span>已连接 {{ store.connectedCount }}/{{ store.piles.length }}</span>
      <span>已登录 {{ store.loggedInCount }}/{{ store.piles.length }}</span>
    </div>
    <ElInput
      v-model="query"
      data-testid="pile-search"
      clearable
      placeholder="搜索桩号"
      aria-label="搜索充电桩"
    >
      <template #prefix>
        <Search :size="15" />
      </template>
    </ElInput>
    <div class="pile-list">
      <div
        v-for="pile in filteredPiles"
        :key="pile.pileCode"
        class="pile-row"
        :class="{ selected: pile.pileCode === store.selectedPileCode }"
      >
        <ElCheckbox
          :model-value="store.selectedPileCodes.includes(pile.pileCode)"
          :aria-label="`批量选择 ${pile.pileCode}`"
          @update:model-value="store.togglePileSelection(pile.pileCode, Boolean($event))"
        />
        <button
          type="button"
          class="pile-main"
          @click="store.selectPile(pile.pileCode)"
        >
          <strong>{{ typeLabel(pile.pileType) }} {{ pile.pileCode }}</strong><small>{{ pile.gunCount }} 枪 · {{ statusLabel(pile.status) }}</small>
        </button>
        <span class="signals"><i
          :class="{ on: pile.connected }"
          title="连接状态"
        /><i
          :class="{ on: pile.loggedIn }"
          title="登录状态"
        /></span>
        <span class="row-actions">
          <ElTooltip :content="store.copyDisabledReason || '复制'"><span><ElButton
            text
            circle
            aria-label="复制充电桩"
            :disabled="Boolean(store.copyDisabledReason)"
            @click="copy(pile.pileCode)"
          ><Copy :size="14" /></ElButton></span></ElTooltip>
          <ElTooltip :content="store.deleteDisabledReason(pile) || '删除'"><span><ElButton
            text
            circle
            aria-label="删除充电桩"
            :disabled="Boolean(store.deleteDisabledReason(pile))"
            @click.stop="remove(pile.pileCode)"
          ><Trash2 :size="14" /></ElButton></span></ElTooltip>
        </span>
      </div>
      <ElEmpty
        v-if="filteredPiles.length === 0"
        :image-size="48"
        description="暂无匹配的充电桩"
      />
    </div>
  </aside>
</template>

<style scoped>
.pile-sidebar{display:flex;min-height:0;height:100%;flex-direction:column;gap:10px;padding:14px;border-right:1px solid var(--color-border);background:var(--color-surface)}
.sidebar-heading,.sidebar-heading>div,.summary,.pile-row,.pile-main,.row-actions{display:flex;align-items:center}.sidebar-heading{justify-content:space-between}.sidebar-heading>div{gap:8px}.sidebar-heading strong{font-size:15px}.sidebar-heading span,.summary{color:var(--color-muted);font-size:12px}.summary{justify-content:space-between;padding:8px;background:#f6f8fb;border:1px solid var(--color-border);border-radius:6px}.pile-list{display:flex;min-height:0;flex:1;flex-direction:column;gap:4px;overflow:auto}.pile-row{position:relative;width:100%;min-height:58px;gap:8px;padding:8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--color-text);text-align:left;cursor:pointer}.pile-row:hover{background:#f6f8fb}.pile-row.selected{border-color:#93b4ef;background:#eef5ff}.pile-main{min-width:0;flex:1;align-items:flex-start;flex-direction:column;gap:4px}.pile-main strong{max-width:100%;overflow:hidden;font-size:12px;text-overflow:ellipsis;white-space:nowrap}.pile-main small{color:var(--color-muted)}.signals{display:flex;gap:4px}.signals i{width:7px;height:7px;border-radius:50%;background:#cbd1da}.signals i.on{background:var(--color-success)}.row-actions{display:none}.pile-row:hover .row-actions,.pile-row:focus .row-actions{display:flex}.row-actions :deep(.el-button){width:24px;height:24px;margin:0}
</style>
