<script setup lang="ts">
import { computed, ref } from 'vue'
import { AlertTriangle, CheckCircle2, X } from '@lucide/vue'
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
const pileType = computed(() => props.targetPileType ?? guns.pileFor(identity.value.pileId)?.pileType ?? 'DC')
const target = computed(() => {
  return { ...identity.value, pileType: pileType.value }
})
const formMode = ref<'AUTO' | 'MANUAL'>('AUTO')
const mode = computed(() => props.targetMode ?? store.progressFor(`${target.value.pileId}:${target.value.gunId}`)?.mode ?? formMode.value)
const abnormal = (reason: 'bms-timeout' | 'charging-abort') => store.bmsAbnormal(target.value, reason)
</script>

<template>
  <aside
    v-if="drawers.current"
    class="scenario-drawer"
    :aria-label="drawers.current.kind === 'scenario' ? '场景控制抽屉' : '故障注入抽屉'"
  >
    <header>
      <div><strong>{{ drawers.current.kind === 'scenario' ? '场景控制' : '故障注入' }}</strong><span>{{ target.pileId }} · {{ target.gunId }} 枪</span></div><ElButton
        circle
        text
        aria-label="关闭抽屉"
        @click="drawers.close"
      >
        <X :size="17" />
      </ElButton>
    </header>
    <div class="drawer-content">
      <template v-if="drawers.current.kind === 'scenario'">
        <div
          v-if="target.pileType === 'DC'"
          class="bms-actions"
        >
          <ElButton
            v-if="mode === 'MANUAL'"
            aria-label="BMS 就绪"
            @click="store.bmsReady(target)"
          >
            <CheckCircle2 :size="15" />BMS 就绪
          </ElButton>
          <ElDropdown
            :teleported="false"
            @command="abnormal($event as 'bms-timeout' | 'charging-abort')"
          >
            <ElButton aria-label="BMS 异常">
              <AlertTriangle :size="15" />BMS 异常
            </ElButton><template #dropdown>
              <ElDropdownMenu>
                <ElDropdownItem command="bms-timeout">
                  BMS 超时
                </ElDropdownItem><ElDropdownItem command="charging-abort">
                  充电中止
                </ElDropdownItem>
              </ElDropdownMenu>
            </template>
          </ElDropdown>
        </div>
        <ScenarioForm
          :key="drawers.current.target"
          :store="store"
          :target="target"
          @mode-change="formMode = $event"
        />
      </template>
      <FaultDrawer
        v-else
        :store="store"
        :target="target"
      />
    </div>
  </aside>
</template>

<style scoped>
.scenario-drawer{position:absolute;z-index:20;right:0;bottom:0;display:flex;width:min(760px,calc(100vw - 280px));height:min(82vh,760px);flex-direction:column;border:1px solid var(--color-border);background:var(--color-surface);box-shadow:0 12px 32px rgb(20 36 60 / 18%)}header,.bms-actions{display:flex;align-items:center}header{justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--color-border)}header>div{display:flex;align-items:baseline;gap:9px}header strong{font-size:15px}header span{color:var(--color-muted);font-size:11px}.drawer-content{min-height:0;flex:1;overflow:auto;padding:14px}.bms-actions{justify-content:flex-end;gap:6px;margin-bottom:10px}.bms-actions :deep(.el-button){margin:0}.bms-actions :deep(svg){margin-right:4px}
</style>
