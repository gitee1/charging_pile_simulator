<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { Cable, Power, RefreshCw } from '@lucide/vue'
import { ElAlert, ElButton, ElEmpty, ElMessageBox } from 'element-plus'
import GunPanel from './GunPanel.vue'
import { getPilesStore, type PilesStore } from '../stores/piles'
import { getGunsStore, type GunsStore, type PileOperation } from '../stores/guns'

const props = defineProps<{ store?: GunsStore; pileCode?: string; piles?: PilesStore }>()
const store = props.store ?? getGunsStore()
const piles = props.piles ?? getPilesStore()
const selectedPileCode = computed(() => props.pileCode ?? piles.selectedPileCode ?? '')
const pile = computed(() => store.pileFor(selectedPileCode.value))
const guns = computed(() => pile.value?.guns ?? [])
onMounted(() => { if (!store.hasSnapshot) void store.refresh(); void store.startLive() })

async function runPileAction(operation: PileOperation) {
  if (!selectedPileCode.value) return
  if (operation !== 'pileRecover') {
    const isVehiclePile = pile.value?.protocolFamily !== 'TWO_WHEEL'
    const disconnect = operation === 'pileDisconnect'
    const action = disconnect ? '断开网络' : isVehiclePile ? '断电重启' : '设备重启'
    const message = isVehiclePile
      ? disconnect
        ? '当前桩将断开平台连接。充电中的订单按该桩的断网策略继续充电或停止。'
        : '当前桩将停止充电并重新登录平台，按断电时的计量补传账单。'
      : `${action}将影响当前桩全部端口，是否继续？`
    try {
      await ElMessageBox.confirm(message, `${action}确认`, {
        type: 'warning', confirmButtonText: action, cancelButtonText: '取消',
      })
    } catch { return }
  }
  await store.runPileAction(operation, selectedPileCode.value)
}
</script>

<template>
  <section class="gun-grid-shell">
    <div class="gun-toolbar">
      <div><h2>{{ selectedPileCode ? `${pile?.protocolFamily === 'TWO_WHEEL' ? '两轮端口' : '充电枪'} · ${selectedPileCode}` : '充电设备' }}</h2><span>{{ pile ? `${pile.protocolFamily === 'TWO_WHEEL' ? '两轮车充电桩' : pile.pileType === 'AC' ? '交流桩' : '直流桩'} · ${guns.length} ${pile.protocolFamily === 'TWO_WHEEL' ? '端口' : '枪'}` : '请选择充电桩' }}</span></div>
      <div
        v-if="pile"
        class="pile-actions"
      >
        <ElButton
          aria-label="断开桩网络"
          @click="runPileAction('pileDisconnect')"
        >
          <Cable :size="15" />断网
        </ElButton><ElButton
          aria-label="恢复桩网络"
          @click="runPileAction('pileRecover')"
        >
          <RefreshCw :size="15" />恢复
        </ElButton><ElButton
          aria-label="重启充电桩"
          @click="runPileAction('pileRestart')"
        >
          <Power :size="15" />{{ pile.protocolFamily === 'TWO_WHEEL' ? '重启' : '断电重启' }}
        </ElButton>
      </div>
    </div>
    <ElAlert
      v-if="store.error"
      :title="store.error"
      type="error"
      show-icon
      :closable="false"
    />
    <ElAlert
      v-else-if="store.notice"
      :title="store.notice"
      type="success"
      show-icon
      :closable="false"
    />
    <div
      v-if="pile && guns.length"
      data-testid="gun-grid"
      class="stable-gun-grid"
    >
      <GunPanel
        v-for="gun in guns"
        :key="gun.gunCode"
        :pile-code="pile.pileCode"
        :pile-type="pile.pileType"
        :protocol-family="pile.protocolFamily"
        :active-gear-power="pile.activeGearPower"
        :gun="gun"
        :store="store"
        :piles="piles"
      />
    </div>
    <ElEmpty
      v-else
      :image-size="64"
      :description="selectedPileCode ? '当前充电桩暂无枪快照' : '请选择充电桩'"
    />
  </section>
</template>

<style scoped>
.gun-grid-shell { display: flex; min-width: 0; flex-direction: column; gap: 14px; }
.gun-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}
.gun-toolbar > div:first-child { display: grid; min-width: 0; gap: 4px; }
.gun-toolbar h2 {
  margin: 0;
  color: var(--text-workspace);
  font-size: 17px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.gun-toolbar span { color: var(--text-secondary); font-size: 12px; }
.pile-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.pile-actions :deep(.el-button) { min-height: 32px; margin: 0; padding-inline: 11px; border-radius: 7px; }
.pile-actions :deep(svg) { margin-right: 4px; }
.gun-grid-shell :deep(.el-alert) { --el-alert-title-font-size: 12px; --el-alert-padding: 8px 12px; }
.gun-grid-shell :deep(.el-alert--success.is-light) { color: var(--text-success); background: var(--surface-success); }
.gun-grid-shell :deep(.el-alert--error.is-light) { color: var(--text-danger); background: var(--surface-danger); }
.stable-gun-grid {
  display: grid;
  min-width: 0;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 346px), 1fr));
  align-items: stretch;
  gap: 14px;
}
.stable-gun-grid > * { min-width: 0; }
.stable-gun-grid > :only-child { width: 100%; max-width: 720px; }
</style>
