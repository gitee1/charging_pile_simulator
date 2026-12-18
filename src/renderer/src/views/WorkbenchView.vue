<script setup lang="ts">
import { inject, onMounted, ref } from 'vue'
import { routerKey } from 'vue-router'
import { ElAlert, ElMessageBox } from 'element-plus'

import GunGrid from '../components/GunGrid.vue'
import PileHeader from '../components/PileHeader.vue'
import PileSidebar from '../components/PileSidebar.vue'
import ScenarioDrawerHost from '../components/ScenarioDrawerHost.vue'
import { getPilesStore } from '../stores/piles'

const store = getPilesStore()
const router = inject(routerKey, null)
const feedback = ref('')
onMounted(() => { void store.refresh() })
const openCreate = () => router?.push({ path: '/piles', query: { mode: 'create' } })
async function importConfiguration(format: 'json' | 'csv') {
  const result = await store.importConfiguration(format)
  if (store.error.includes('桩号已存在')) {
    try { await ElMessageBox.confirm('检测到重复桩号，确认后使用已选内容覆盖。是否继续？', '重复桩号确认', { confirmButtonText: '继续导入', cancelButtonText: '取消', type: 'warning' }); await store.importConfiguration(format, true) } catch { feedback.value = '已取消重复桩号确认'; return }
  }
  feedback.value = result && typeof result === 'object' && 'canceled' in result && result.canceled ? '已取消导入' : store.error || '配置导入成功，已刷新最新快照'
}
async function exportConfiguration() { const result = await store.exportConfiguration(true); const canceled = result === false || (result && typeof result === 'object' && 'canceled' in result && result.canceled); feedback.value = canceled ? '已取消导出' : store.error || '配置导出成功' }
</script>

<template>
  <section
    class="workbench"
    data-view="workbench"
  >
    <ElAlert
      v-if="feedback || store.error"
      class="workbench-feedback"
      :title="feedback || store.error"
      :type="store.error ? 'error' : 'success'"
      show-icon
      :closable="false"
      data-testid="workbench-feedback"
    />
    <PileHeader
      :store="store"
      @create="openCreate"
      @import="importConfiguration"
      @export="exportConfiguration"
    />
    <div class="workbench-body">
      <PileSidebar
        :store="store"
        @create="openCreate"
        @copy="store.copyPile"
      />
      <main
        class="gun-workspace"
        data-slot="gun-grid"
      >
        <GunGrid />
      </main>
      <div
        class="drawer-host"
        data-slot="scenario-drawer-host"
      >
        <ScenarioDrawerHost />
      </div>
    </div>
  </section>
</template>

<style scoped>
.workbench {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}
.workbench-feedback { flex: none; }
.workbench-body {
  display: grid;
  min-height: 0;
  flex: 1;
  grid-template-columns: clamp(224px, 21%, 284px) minmax(0, 1fr);
  background: var(--surface-workspace);
}
.gun-workspace {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: clamp(12px, 1.15vw, 22px);
}
.drawer-host { position: absolute; right: 12px; bottom: calc(var(--protocol-dock-height) + 12px); }
</style>
