<script setup lang="ts">
import { inject } from 'vue'
import { RouterLink, RouterView, routerKey } from 'vue-router'
import InspectorPanel from '../components/InspectorPanel.vue'
import ProtocolDock from '../components/ProtocolDock.vue'
const hasRouter = inject(routerKey, null) !== null
const nav = [{ to: '/workbench', label: '工作台' }, { to: '/piles', label: '桩配置' }, { to: '/scenarios', label: '场景编排' }, { to: '/billing', label: '计费模型' }, { to: '/platform', label: '平台设置' }, { to: '/orders', label: '订单中心' }, { to: '/protocol', label: '协议日志' }]
</script>
<template>
  <div class="shell">
    <aside
      data-slot="left-navigation"
      class="left"
    >
      <h1 class="brand">
        云快充桩模拟器
      </h1>
      <nav>
        <template v-if="hasRouter">
          <RouterLink
            v-for="item in nav"
            :key="item.to"
            :to="item.to"
          >
            {{ item.label }}
          </RouterLink>
        </template>
        <template v-else>
          <a
            v-for="item in nav"
            :key="item.to"
            :href="'#' + item.to"
          >
            {{ item.label }}
          </a>
        </template>
      </nav>
    </aside>
    <main
      data-slot="center-router-view"
      class="center"
    >
      <RouterView v-if="hasRouter" />
      <div
        v-else
        data-view="workbench"
      >
        工作台
      </div>
    </main>
    <aside
      data-slot="right-inspector"
      class="right"
    >
      <InspectorPanel />
    </aside>
    <footer
      data-slot="protocol-dock"
      class="dock"
    >
      <ProtocolDock />
    </footer>
  </div>
</template>
<style scoped>
.shell { --protocol-dock-height: 42px; display: grid; grid-template-columns: 220px minmax(500px, 1fr) 280px; grid-template-rows: minmax(0, 1fr) var(--protocol-dock-height); width: 100%; height: 100%; gap: 1px; background: var(--color-border); }
.left, .right, .center, .dock { background: var(--color-surface); min-width: 0; }
.left { padding: 18px 12px; }.brand { font-size: 16px; font-weight: 700; margin: 0 8px 18px; }.left nav { display: grid; gap: 4px; }.left a { padding: 9px 10px; color: var(--color-muted); text-decoration: none; border-radius: var(--radius); }.center { overflow: auto; padding: 20px; }.right { padding: 18px; border-left: 1px solid var(--color-border); }.right h2 { font-size: 16px; margin: 0 0 8px; }.right p { color: var(--color-muted); font-size: 13px; }.dock { grid-column: 1 / -1; display: flex; align-items: center; gap: 18px; padding: 0 16px; border-top: 1px solid var(--color-border); font-size: 13px; }.dock span { color: var(--color-muted); }
</style>
