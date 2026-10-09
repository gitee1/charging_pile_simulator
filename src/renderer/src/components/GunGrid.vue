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
    const action = operation === 'pileDisconnect' ? '断开网络' : '设备重启'
    try { await ElMessageBox.confirm(`${action}将影响当前桩全部充电枪，是否继续？`, `${action}确认`, { type: 'warning', confirmButtonText: '继续', cancelButtonText: '取消' }) } catch { return }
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
          <Power :size="15" />重启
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
.gun-grid-shell{display:flex;min-width:0;flex-direction:column;gap:12px}.gun-toolbar,.gun-toolbar>div,.pile-actions{display:flex;align-items:center}.gun-toolbar{min-height:38px;justify-content:space-between;gap:12px}.gun-toolbar>div:first-child{gap:10px}.gun-toolbar h2{margin:0;font-size:16px;letter-spacing:0}.gun-toolbar span{color:var(--color-muted);font-size:12px}.pile-actions{gap:6px}.pile-actions :deep(.el-button){margin:0}.pile-actions :deep(svg){margin-right:4px}.stable-gun-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));align-items:start;gap:12px;min-width:0}.stable-gun-grid>*{min-width:0}
</style>
