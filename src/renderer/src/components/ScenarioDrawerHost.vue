<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { AlertTriangle, CheckCircle2, SlidersHorizontal, X } from '@lucide/vue'
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu } from 'element-plus'
import FaultDrawer from './FaultDrawer.vue'
import ScenarioForm from './ScenarioForm.vue'
import { drawersStore, type DrawersStore } from '../stores/drawers'
import { getGunsStore, type GunsStore } from '../stores/guns'
import { getScenariosStore, type ScenariosStore } from '../stores/scenarios'

const props = defineProps<{ store?: ScenariosStore; drawers?: DrawersStore; guns?: GunsStore; targetPileType?: 'AC' | 'DC'; targetMode?: 'AUTO' | 'MANUAL' }>()
const store = props.store ?? getScenariosStore()
const drawers = props.drawers ?? drawersStore
const guns = props.guns ?? getGunsStore()
const identity = computed(() => {
  const [pileId = '', gunId = ''] = drawers.current?.target.split(':') ?? []
  return { pileId, gunId }
})
const pile = computed(() => guns.pileFor(identity.value.pileId))
const target = computed(() => ({ ...identity.value, pileType: props.targetPileType ?? pile.value?.pileType ?? 'DC' }))
const targetName = computed(() => pile.value?.guns.find(({ gunCode }) => gunCode === target.value.gunId)?.displayName || `${target.value.gunId} 枪`)
const isFault = computed(() => drawers.current?.kind === 'fault')
const title = computed(() => isFault.value ? '故障注入' : '场景控制')
const formMode = ref<'AUTO' | 'MANUAL'>('AUTO')
const mode = computed(() => props.targetMode ?? store.progressFor(`${target.value.pileId}:${target.value.gunId}`)?.mode ?? formMode.value)
const abnormal = (reason: 'bms-timeout' | 'charging-abort') => store.bmsAbnormal(target.value, reason)

const panel = useTemplateRef('panel')
const closeButton = useTemplateRef('closeButton')
let restoreFocus: (() => void) | undefined
watch(() => drawers.current, (request, previous) => {
  if (request?.kind !== previous?.kind || request?.target !== previous?.target) formMode.value = 'AUTO'
})
watch(() => drawers.current, (request) => {
  if (!request) {
    restoreFocus?.()
    restoreFocus = undefined
    return
  }
  const active = globalThis.document.activeElement
  if (active instanceof globalThis.HTMLElement && !panel.value?.contains(active)) {
    restoreFocus = () => active.focus({ preventScroll: true })
  }
  closeButton.value?.focus({ preventScroll: true })
}, { flush: 'post' })
</script>

<template>
  <aside
    v-if="drawers.current"
    ref="panel"
    class="workbench-drawer"
    :class="{ 'workbench-drawer--fault': isFault }"
    :aria-label="`${title}抽屉`"
    @keydown.esc.stop="drawers.close"
  >
    <header class="drawer-header">
      <span
        class="drawer-icon"
        aria-hidden="true"
      >
        <AlertTriangle
          v-if="isFault"
          :size="19"
        />
        <SlidersHorizontal
          v-else
          :size="19"
        />
      </span>
      <div class="drawer-title">
        <h2>{{ title }}</h2>
        <p><strong>{{ target.pileType === 'AC' ? '交流' : '直流' }} · {{ targetName }}</strong><span>{{ target.pileId }}</span></p>
      </div>
      <button
        ref="closeButton"
        class="drawer-close"
        type="button"
        aria-label="关闭抽屉"
        title="关闭（Esc）"
        @click="drawers.close"
      >
        <X
          :size="18"
          aria-hidden="true"
        />
      </button>
    </header>
    <div class="drawer-content">
      <ScenarioForm
        v-if="!isFault"
        :key="drawers.current.target"
        :store="store"
        :target="target"
        @mode-change="formMode = $event"
      >
        <template
          v-if="target.pileType === 'DC'"
          #runtime-actions
        >
          <ElButton
            v-if="mode === 'MANUAL'"
            aria-label="BMS 就绪"
            @click="store.bmsReady(target)"
          >
            <CheckCircle2
              :size="15"
              aria-hidden="true"
            />BMS 就绪
          </ElButton>
          <ElDropdown
            :teleported="false"
            @command="abnormal($event as 'bms-timeout' | 'charging-abort')"
          >
            <ElButton aria-label="BMS 异常">
              <AlertTriangle
                :size="15"
                aria-hidden="true"
              />BMS 异常
            </ElButton>
            <template #dropdown>
              <ElDropdownMenu>
                <ElDropdownItem command="bms-timeout">
                  BMS 超时
                </ElDropdownItem>
                <ElDropdownItem command="charging-abort">
                  充电中止
                </ElDropdownItem>
              </ElDropdownMenu>
            </template>
          </ElDropdown>
        </template>
      </ScenarioForm>
      <FaultDrawer
        v-else
        :key="drawers.current.target"
        :store="store"
        :target="target"
      />
    </div>
  </aside>
</template>

<style scoped>
.workbench-drawer {
  --drawer-gutter: 16px;
  --el-color-primary: var(--accent-workspace);
  --el-border-radius-base: 7px;
  position: absolute;
  z-index: 20;
  right: 0;
  bottom: 0;
  display: flex;
  width: min(720px, calc(100vw - var(--shell-left-width, 146px) - 24px));
  height: min(780px, calc(100vh - var(--protocol-dock-height, 42px) - 78px));
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--surface-workspace);
  box-shadow: 0 10px 30px rgb(20 36 60 / 20%);
  color: var(--text-workspace);
}
.workbench-drawer--fault {
  width: min(638px, calc(100vw - var(--shell-left-width, 146px) - 24px));
  height: auto;
  max-height: calc(100vh - var(--protocol-dock-height, 42px) - 78px);
}
.drawer-header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 11px;
  padding: 12px var(--drawer-gutter);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.drawer-icon {
  display: grid;
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  place-items: center;
  border-radius: 8px;
  background: var(--surface-selected);
  color: var(--accent-workspace);
}
.workbench-drawer--fault .drawer-icon { background: var(--surface-warning); color: var(--text-warning); }
.drawer-title { min-width: 0; flex: 1; }
.drawer-title h2 { margin: 0; font-size: 17px; line-height: 1.4; }
.drawer-title p {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin: 2px 0 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.drawer-title strong { font-weight: 600; }
.drawer-close {
  display: grid;
  width: 32px;
  height: 32px;
  flex: none;
  place-items: center;
  border: 1px solid var(--border-quiet);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--text-secondary);
  cursor: pointer;
}
.drawer-close:hover { border-color: var(--accent-outline); background: var(--surface-selected); color: var(--accent-workspace); }
.workbench-drawer :is(button, a):focus-visible { outline: 2px solid var(--accent-workspace); outline-offset: 2px; }
.drawer-content { display: flex; min-height: 0; flex: 1; flex-direction: column; }
</style>
