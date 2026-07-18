<script setup lang="ts">
import { inject, onMounted } from 'vue'
import { routerKey } from 'vue-router'

import GunGrid from '../components/GunGrid.vue'
import PileHeader from '../components/PileHeader.vue'
import PileSidebar from '../components/PileSidebar.vue'
import ScenarioDrawerHost from '../components/ScenarioDrawerHost.vue'
import { getPilesStore } from '../stores/piles'

const store = getPilesStore()
const router = inject(routerKey, null)
onMounted(() => { void store.refresh() })
const openCreate = () => router?.push('/piles')
</script>

<template>
  <section
    class="workbench"
    data-view="workbench"
  >
    <PileHeader
      :store="store"
      @create="openCreate"
      @import="store.importConfiguration"
      @export="store.exportConfiguration(true)"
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
.workbench{display:flex;height:100%;min-height:0;flex-direction:column}.workbench-body{display:grid;min-height:0;flex:1;grid-template-columns:250px minmax(0,1fr);background:#f7f9fc}.gun-workspace{min-width:0;overflow:auto;padding:16px}.drawer-host{position:absolute;right:0;bottom:0}
</style>
