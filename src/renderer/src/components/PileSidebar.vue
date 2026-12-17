<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
  Copy,
  GripVertical,
  Pencil,
  Plus,
  Search,
  Square,
  Trash2,
  Play,
} from "@lucide/vue";
import {
  ElButton,
  ElCheckbox,
  ElEmpty,
  ElInput,
  ElMessageBox,
  ElTooltip,
} from "element-plus";

import { MAX_CONFIGURED_PILES } from "../../../core/domain/pile-fields";
import type { PilesStore } from "../stores/piles";

const props = defineProps<{ store: PilesStore }>();
const emit = defineEmits<{
  create: [];
  copy: [pileCode: string, newPileCode: string];
  select: [pileCode: string];
}>();
type DragStartEvent = {
  dataTransfer: {
    effectAllowed: string;
    setData(format: string, data: string): void;
  } | null;
};
const query = ref("");
const draggedPileCode = ref<string | null>(null);
const dragOverPileCode = ref<string | null>(null);
const contextMenu = ref<{ pileCode: string; x: number; y: number } | null>(
  null,
);
const filteredPiles = computed(() => {
  const keyword = query.value.trim().toLowerCase();
  return keyword
    ? props.store.piles.filter((pile) =>
        `${pile.displayName} ${pile.pileCode} ${pile.protocolFamily} ${pile.pileType}`
          .toLowerCase()
          .includes(keyword),
      )
    : props.store.piles;
});
const filteredPileCodes = computed(() =>
  filteredPiles.value.map((pile) => pile.pileCode),
);
const selectedVisibleCount = computed(
  () =>
    filteredPileCodes.value.filter((pileCode) =>
      props.store.selectedPileCodes.includes(pileCode),
    ).length,
);
const contextMenuPile = computed(() => {
  const pileCode = contextMenu.value?.pileCode;
  return props.store.piles.find((pile) => pile.pileCode === pileCode) ?? null;
});
const contextMenuActionLabel = computed(() =>
  contextMenuPile.value?.status === "STOPPED" ? "启动充电桩" : "停止充电桩",
);
const familyLabel = (protocolFamily: "V16" | "TWO_WHEEL") =>
  protocolFamily === "TWO_WHEEL" ? "两轮车" : "四轮车";
const typeLabel = (pile: {
  protocolFamily: "V16" | "TWO_WHEEL";
  pileType: "AC" | "DC";
}) =>
  pile.protocolFamily === "TWO_WHEEL"
    ? ""
    : pile.pileType === "AC"
      ? "交流"
      : "直流";
const codeLabel = (protocolFamily: "V16" | "TWO_WHEEL") =>
  protocolFamily === "TWO_WHEEL" ? "主板编号" : "桩号";
const statusLabel = (status: string) =>
  ({
    STOPPED: "已停止",
    RUNNING: "运行中",
    STARTING: "启动中",
    STOPPING: "停止中",
  })[status] ?? status;
const statusClass = (status: string) =>
  status === "RUNNING"
    ? "is-running"
    : status === "STOPPED"
      ? "is-stopped"
      : "is-transitioning";

function startDrag(pileCode: string, event: DragStartEvent) {
  draggedPileCode.value = pileCode;
  dragOverPileCode.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", pileCode);
  }
}

function dragOver(pileCode: string) {
  if (draggedPileCode.value && draggedPileCode.value !== pileCode)
    dragOverPileCode.value = pileCode;
}

function endDrag() {
  draggedPileCode.value = null;
  dragOverPileCode.value = null;
}

function closeContextMenu() {
  contextMenu.value = null;
}

function openContextMenu(pileCode: string, event: MouseEvent) {
  event.preventDefault();
  const menuWidth = 152;
  const menuHeight = 42;
  contextMenu.value = {
    pileCode,
    x: Math.min(event.clientX, Math.max(8, window.innerWidth - menuWidth - 8)),
    y: Math.min(
      event.clientY,
      Math.max(8, window.innerHeight - menuHeight - 8),
    ),
  };
}

async function runContextMenuAction() {
  const pile = contextMenuPile.value;
  closeContextMenu();
  if (!pile || props.store.busy) return;
  if (pile.status === "STOPPED") {
    await props.store.batchStart([pile.pileCode]);
  } else {
    await props.store.batchStop([pile.pileCode]);
  }
}

function selectAllVisible() {
  props.store.selectAllPiles(filteredPileCodes.value);
}

function invertVisibleSelection() {
  props.store.invertPileSelection(filteredPileCodes.value);
}

async function dropOn(targetPileCode: string) {
  const sourcePileCode = draggedPileCode.value;
  endDrag();
  if (!sourcePileCode || sourcePileCode === targetPileCode) return;
  const nextOrder = props.store.piles
    .map((pile) => pile.pileCode)
    .filter((pileCode) => pileCode !== sourcePileCode);
  const targetIndex = nextOrder.indexOf(targetPileCode);
  if (targetIndex < 0) return;
  nextOrder.splice(targetIndex, 0, sourcePileCode);
  await props.store.reorderPiles(nextOrder);
}

async function rename(pileCode: string) {
  const pile = props.store.piles.find(
    (candidate) => candidate.pileCode === pileCode,
  );
  if (!pile) return;
  try {
    const value = await ElMessageBox.prompt(
      "名称只用于列表识别，不会改变协议桩号。",
      "设置充电桩名称",
      {
        inputValue: pile.displayName,
        inputPlaceholder: "例如：A区 1 号快充桩",
        inputValidator: (input) =>
          input.trim().length <= 40 ? true : "名称不能超过 40 个字符",
        confirmButtonText: "保存",
        cancelButtonText: "取消",
      },
    );
    await props.store.renamePile(pileCode, value.value.trim());
  } catch {
    /* canceled */
  }
}

async function copy(pileCode: string) {
  try {
    const pile = props.store.piles.find(
      (candidate) => candidate.pileCode === pileCode,
    );
    const twoWheel = pile?.protocolFamily === "TWO_WHEEL";
    const value = await ElMessageBox.prompt(
      twoWheel ? "请输入新的 16 位主板编号" : "请输入新的 14 位桩号",
      "复制充电桩",
      {
        inputPattern: twoWheel ? /^\d{16}$/ : /^\d{14}$/,
        inputErrorMessage: twoWheel
          ? "主板编号必须是 16 位数字"
          : "桩号必须是 14 位数字",
        confirmButtonText: "复制",
        cancelButtonText: "取消",
      },
    );
    emit("copy", pileCode, value.value);
  } catch {
    /* canceled */
  }
}

async function remove(pileCode: string) {
  try {
    await ElMessageBox.confirm(`确定删除充电桩 ${pileCode}？`, "删除确认", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消",
    });
    await props.store.deletePile(pileCode);
  } catch {
    /* canceled */
  }
}

function selectPile(pileCode: string) {
  props.store.selectPile(pileCode);
  emit("select", pileCode);
}

function handleWindowKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") closeContextMenu();
}

onMounted(() => {
  window.addEventListener("click", closeContextMenu);
  window.addEventListener("keydown", handleWindowKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("click", closeContextMenu);
  window.removeEventListener("keydown", handleWindowKeydown);
});
</script>

<template>
  <aside class="pile-sidebar" aria-label="充电桩列表">
    <div class="sidebar-heading">
      <div>
        <strong>充电桩</strong>
        <span>{{ store.piles.length }}/{{ MAX_CONFIGURED_PILES }}</span>
      </div>
      <ElTooltip
        :content="store.createDisabledReason || '新建充电桩'"
        placement="top"
      >
        <span
          ><ElButton
            circle
            size="small"
            :disabled="Boolean(store.createDisabledReason)"
            aria-label="新建充电桩"
            @click="emit('create')"
            ><Plus :size="16" /></ElButton
        ></span>
      </ElTooltip>
    </div>
    <div class="summary" aria-label="连接状态汇总">
      <span>已连接 <strong>{{ store.connectedCount }}/{{ store.piles.length }}</strong></span>
      <span>已登录 <strong>{{ store.loggedInCount }}/{{ store.piles.length }}</strong></span>
    </div>
    <ElInput
      v-model="query"
      data-testid="pile-search"
      clearable
      placeholder="搜索名称或桩号"
      aria-label="搜索充电桩"
    >
      <template #prefix>
        <Search :size="15" />
      </template>
    </ElInput>
    <div class="selection-toolbar" aria-label="批量选择快捷操作">
      <span class="selection-count"
        >已选 {{ store.selectedPileCodes.length }} 个</span
      >
      <div class="selection-actions">
        <button
          type="button"
          class="selection-action"
          :disabled="filteredPiles.length === 0"
          @click="selectAllVisible"
        >
          全选
        </button>
        <button
          type="button"
          class="selection-action"
          :disabled="filteredPiles.length === 0"
          @click="invertVisibleSelection"
        >
          反选
        </button>
        <button
          type="button"
          class="selection-action"
          :disabled="store.selectedPileCodes.length === 0"
          @click="store.clearPileSelection"
        >
          全部取消
        </button>
      </div>
    </div>
    <div class="pile-list">
      <p class="sidebar-hint">
        拖动左侧把手可调整桩的显示顺序<span v-if="filteredPiles.length > 0"
          >，当前已选 {{ selectedVisibleCount }}/{{
            filteredPiles.length
          }}</span
        >
      </p>
      <div
        v-for="pile in filteredPiles"
        :key="pile.pileCode"
        class="pile-row"
        :class="{
          selected: pile.pileCode === store.selectedPileCode,
          'drag-over': pile.pileCode === dragOverPileCode,
        }"
        @dragover.prevent="dragOver(pile.pileCode)"
        @drop.prevent="dropOn(pile.pileCode)"
        @contextmenu="openContextMenu(pile.pileCode, $event)"
      >
        <div class="pile-card-topline">
          <div class="pile-card-leading">
            <button
              type="button"
              class="drag-handle"
              draggable="true"
              :aria-label="`拖动排序 ${pile.displayName || pile.pileCode}`"
              title="拖动排序"
              @click.stop
              @dragstart.stop="startDrag(pile.pileCode, $event)"
              @dragend.stop="endDrag"
            >
              <GripVertical :size="16" />
            </button>
            <ElCheckbox
              :model-value="store.selectedPileCodes.includes(pile.pileCode)"
              :aria-label="`批量选择 ${pile.displayName || pile.pileCode}`"
              @update:model-value="
                store.togglePileSelection(pile.pileCode, Boolean($event))
              "
            />
            <div class="pile-badges">
              <span class="pile-badge family">{{
                familyLabel(pile.protocolFamily)
              }}</span>
              <span
                v-if="pile.protocolFamily !== 'TWO_WHEEL'"
                class="pile-badge mode"
                >{{ typeLabel(pile) }}</span
              >
            </div>
          </div>
          <div class="row-actions">
            <ElTooltip content="设置名称">
              <span
                ><ElButton
                  text
                  circle
                  aria-label="设置充电桩名称"
                  @click.stop="rename(pile.pileCode)"
                  ><Pencil :size="14" /></ElButton
              ></span>
            </ElTooltip>
            <ElTooltip :content="store.copyDisabledReason || '复制'">
              <span
                ><ElButton
                  text
                  circle
                  aria-label="复制充电桩"
                  :disabled="Boolean(store.copyDisabledReason)"
                  @click.stop="copy(pile.pileCode)"
                  ><Copy :size="14" /></ElButton
              ></span>
            </ElTooltip>
            <ElTooltip :content="store.deleteDisabledReason(pile) || '删除'">
              <span
                ><ElButton
                  text
                  circle
                  aria-label="删除充电桩"
                  :disabled="Boolean(store.deleteDisabledReason(pile))"
                  @click.stop="remove(pile.pileCode)"
                  ><Trash2 :size="14" /></ElButton
              ></span>
            </ElTooltip>
          </div>
        </div>
        <button
          type="button"
          class="pile-main"
          :aria-current="pile.pileCode === store.selectedPileCode ? 'true' : undefined"
          @click="selectPile(pile.pileCode)"
        >
          <strong :title="pile.displayName || undefined">{{
            pile.displayName || `${familyLabel(pile.protocolFamily)}充电桩`
          }}</strong>
          <div class="pile-code-row">
            <span class="pile-code-label">{{
              `${codeLabel(pile.protocolFamily)}：`
            }}</span>
            <code>{{ pile.pileCode }}</code>
          </div>
        </button>
        <hr class="pile-card-divider" aria-hidden="true" />
        <div class="pile-card-footer">
          <span class="pile-meta-item"
            >{{ pile.gunCount }}
            {{ pile.protocolFamily === "TWO_WHEEL" ? "个端口" : "把枪" }}</span
          >
          <span class="pile-status" :class="statusClass(pile.status)">{{
            statusLabel(pile.status)
          }}</span>
          <span class="pile-connection">
            <span :class="{ 'is-positive': pile.connected }">{{
              pile.connected ? "已连接" : "未连接"
            }}</span>
            <span class="connection-separator">·</span>
            <span :class="{ 'is-positive': pile.loggedIn }">{{
              pile.loggedIn ? "已登录" : "未登录"
            }}</span>
          </span>
        </div>
      </div>
      <ElEmpty
        v-if="filteredPiles.length === 0"
        :image-size="48"
        description="暂无匹配的充电桩"
      />
    </div>
    <div
      v-if="contextMenu && contextMenuPile"
      class="pile-context-menu"
      role="menu"
      aria-label="充电桩操作"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @click.stop
    >
      <button
        type="button"
        class="context-menu-item"
        role="menuitem"
        :disabled="store.busy"
        @click="runContextMenuAction"
      >
        <Play v-if="contextMenuPile.status === 'STOPPED'" :size="14" />
        <Square v-else :size="14" />
        {{ contextMenuActionLabel }}
      </button>
    </div>
  </aside>
</template>

<style scoped>
.pile-sidebar {
  display: flex;
  min-width: 0;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  gap: 10px;
  padding: 14px 12px 10px;
  border-right: 1px solid var(--color-border);
  background: var(--surface-muted);
}
.sidebar-heading,
.sidebar-heading > div,
.summary,
.pile-card-topline,
.pile-main,
.row-actions {
  display: flex;
  align-items: center;
}
.sidebar-heading {
  justify-content: space-between;
}
.sidebar-heading > div {
  gap: 8px;
}
.sidebar-heading strong {
  color: var(--text-workspace);
  font-size: 16px;
}
.sidebar-heading > div > span {
  padding: 2px 6px;
  border: 1px solid var(--border-quiet);
  border-radius: 5px;
  background: var(--color-surface);
  font-variant-numeric: tabular-nums;
}
.sidebar-heading span,
.summary,
.sidebar-hint {
  color: var(--text-secondary);
  font-size: 12px;
}
.summary { gap: 5px; }
.summary > span {
  flex: 1;
  padding: 6px 5px;
  border: 1px solid var(--border-quiet);
  border-radius: 6px;
  background: var(--color-surface);
  font-size: 11px;
  text-align: center;
}
.summary strong {
  color: var(--text-workspace);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.pile-sidebar :deep(.el-input__wrapper) { min-height: 34px; border-radius: 7px; }
.selection-toolbar {
  display: flex;
  min-height: 24px;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 0 2px;
}
.selection-count {
  color: var(--text-secondary);
  font-size: 11px;
  white-space: nowrap;
}
.selection-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
.selection-action {
  min-height: 24px;
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--accent-workspace);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.selection-action:hover:not(:disabled) {
  background: #eaf2ff;
}
.selection-action:disabled {
  color: #788899;
  cursor: not-allowed;
}
.sidebar-hint {
  margin: 0 2px;
  font-size: 11px;
  line-height: 1.45;
}
.pile-list {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  padding: 2px 1px 6px;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.pile-context-menu {
  position: fixed;
  z-index: 30;
  min-width: 152px;
  padding: 4px;
  border: 1px solid var(--color-border);
  border-radius: 7px;
  background: var(--color-surface);
  box-shadow: 0 6px 18px rgb(15 23 42 / 16%);
}
.context-menu-item {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 7px;
  padding: 7px 9px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.context-menu-item:hover:not(:disabled) {
  background: #eaf2ff;
  color: var(--color-primary);
}
.context-menu-item:disabled {
  color: #aab4c2;
  cursor: not-allowed;
}
.pile-row {
  position: relative;
  flex: 0 0 auto;
  box-sizing: border-box;
  width: 100%;
  padding: 8px 9px 9px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-text);
  text-align: left;
  transition: border-color 0.15s, background-color 0.15s;
  container-type: inline-size;
}
.pile-row:hover {
  border-color: var(--accent-outline);
}
.pile-row.selected {
  border-color: var(--accent-outline);
  background: var(--surface-selected);
}
.pile-row.selected::before {
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: -1px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent-workspace);
  content: "";
}
.pile-row.drag-over {
  border-color: var(--color-primary);
  border-style: dashed;
  background: #edf5ff;
}
.pile-card-topline {
  min-width: 0;
  min-height: 26px;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 4px;
}
.pile-card-leading {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 4px;
}
.pile-card-leading :deep(.el-checkbox) { height: 24px; margin: 0; }
.drag-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 20px;
  width: 20px;
  height: 24px;
  margin-left: -3px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #6d8197;
  cursor: grab;
}
.drag-handle:active {
  cursor: grabbing;
}
.drag-handle:hover {
  color: #54739f;
}
.pile-badges {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 4px;
}
.pile-badge {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 5px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.pile-badge.family {
  color: var(--accent-workspace);
  background: #e4edf9;
}
.pile-badge.mode {
  color: #4e5f71;
  background: #eaf0f4;
}
.row-actions {
  flex: 0 0 auto;
  margin-left: auto;
  gap: 1px;
}
.row-actions :deep(.el-button) {
  width: 24px;
  height: 26px;
  margin: 0;
  color: var(--text-secondary);
}
.row-actions :deep(.el-button:hover:not(.is-disabled)) {
  color: var(--accent-workspace);
  background: #e4edf9;
}
.row-actions :deep(.el-button.is-disabled) { color: #8d9baa; }
.pile-sidebar :is(.drag-handle, .pile-main, .selection-action):focus-visible {
  outline: 2px solid var(--accent-workspace);
  outline-offset: 1px;
}
.pile-main {
  width: 100%;
  min-width: 0;
  align-items: flex-start;
  flex-direction: column;
  gap: 3px;
  margin-top: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
}
.pile-main strong {
  max-width: 100%;
  overflow: hidden;
  color: var(--text-workspace);
  font-size: 13px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pile-code-row {
  display: flex;
  min-width: 0;
  width: 100%;
  align-items: baseline;
  gap: 6px;
  line-height: 18px;
}
.pile-code-label {
  flex: 0 0 auto;
  color: var(--color-muted);
  font-size: 11px;
}
.pile-code-row code {
  min-width: 0;
  color: var(--text-secondary);
  font-family: Consolas, "Microsoft YaHei", monospace;
  font-size: 11px;
  overflow-wrap: anywhere;
}
.pile-card-divider {
  width: 100%;
  margin: 6px 0 4px;
  border: 0;
  border-top: 1px solid var(--border-quiet);
}
.pile-card-footer {
  display: flex;
  min-width: 0;
  width: 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 1px 6px;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}
.pile-meta-item {
  flex: 0 0 auto;
}
.pile-status {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  font-weight: 600;
}
.pile-status::before {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentcolor;
  content: "";
}
.pile-status.is-running {
  color: var(--text-success);
}
.pile-status.is-stopped {
  color: #64748b;
}
.pile-status.is-transitioning {
  color: var(--text-warning);
}
.pile-connection {
  display: inline-flex;
  min-width: 0;
  margin-left: auto;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pile-connection .is-positive {
  color: var(--text-success);
}
.connection-separator {
  color: #6d8197;
}
@container (max-width: 186px) {
  .pile-card-topline {
    display: grid;
    grid-template-columns: 20px 14px minmax(0, 1fr);
    gap: 3px 4px;
  }
  .pile-card-leading { display: contents; }
  .pile-badges { grid-area: 2 / 1 / 3 / -1; }
  .row-actions { grid-area: 1 / 3; }
}
@media (prefers-reduced-motion: reduce) {
  .pile-row { transition: none; }
}
</style>
