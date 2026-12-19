<script setup lang="ts">
import { computed, inject } from 'vue'
import { BookOpen, Calculator, ClipboardList, Gauge, PlugZap, ScrollText, Settings2, Workflow } from '@lucide/vue'
import { RouterLink, RouterView, routeLocationKey, routerKey } from 'vue-router'
import { APP_NAME } from '../../../core/app-meta'
import appIcon from '../assets/app-icon.svg'
import InspectorPanel from '../components/InspectorPanel.vue'
import ProtocolDock from '../components/ProtocolDock.vue'
import SoftwareUpdate from '../components/SoftwareUpdate.vue'
const hasRouter = inject(routerKey, null) !== null
const route = inject(routeLocationKey, null)
const showInspector = computed(() => !route?.meta.hideInspector)
const nav = [
  { to: '/workbench', label: '工作台', icon: Gauge },
  { to: '/piles', label: '桩配置', icon: PlugZap },
  { to: '/scenarios', label: '场景编排', icon: Workflow },
  { to: '/billing', label: '计费模型', icon: Calculator },
  { to: '/platform', label: '平台设置', icon: Settings2 },
  { to: '/orders', label: '订单中心', icon: ClipboardList },
  { to: '/protocol', label: '协议日志', icon: ScrollText },
  { to: '/help', label: '使用帮助', icon: BookOpen },
]
</script>
<template>
  <div
    class="shell"
    :class="{ 'shell--without-inspector': !showInspector }"
  >
    <aside
      data-slot="left-navigation"
      class="left"
    >
      <h1 class="brand">
        <img
          class="brand-mark"
          :src="appIcon"
          alt=""
          width="32"
          height="32"
        >
        <span class="brand-name">{{ APP_NAME }}</span>
      </h1>
      <nav aria-label="主导航">
        <template v-if="hasRouter">
          <RouterLink
            v-for="item in nav"
            :key="item.to"
            :to="item.to"
          >
            <component
              :is="item.icon"
              :size="16"
              aria-hidden="true"
            />
            {{ item.label }}
          </RouterLink>
        </template>
        <template v-else>
          <a
            v-for="item in nav"
            :key="item.to"
            :href="'#' + item.to"
          >
            <component
              :is="item.icon"
              :size="16"
              aria-hidden="true"
            />
            {{ item.label }}
          </a>
        </template>
      </nav>
      <div class="left-footer">
        <SoftwareUpdate />
      </div>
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
      v-show="showInspector"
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
.shell {
  --protocol-dock-height: 42px;
  --shell-left-width: clamp(146px, 10vw, 174px);
  --shell-right-width: clamp(244px, 16vw, 296px);
  display: grid;
  grid-template-columns: var(--shell-left-width) minmax(0, 1fr) var(--shell-right-width);
  grid-template-rows: minmax(0, 1fr) var(--protocol-dock-height);
  width: 100%;
  height: 100%;
  background: var(--surface-workspace);
}
.shell--without-inspector { grid-template-columns: var(--shell-left-width) minmax(0, 1fr); }
.left, .right, .center, .dock { min-width: 0; min-height: 0; }
.left {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  padding: 20px 12px;
  background: #182f46;
  color: #c6d6e5;
}
.brand {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0 0 16px;
  padding: 0 0 17px;
  border-bottom: 1px solid #34495e;
  color: #f5f9ff;
  font-size: 13px;
  line-height: 1.35;
}
.brand-mark { display: block; width: 30px; height: 30px; flex: none; }
.brand-name { font-weight: 650; }
.left-footer { margin-top: auto; padding-top: 18px; }
.left-footer :deep(.update-trigger) { border-top-color: #34495e; }
.left nav { display: grid; gap: 4px; }
.left a {
  display: flex;
  min-height: 38px;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  color: inherit;
  font-size: 13px;
  text-decoration: none;
}
.left a:hover { background: #243e57; color: #fff; }
.left a.router-link-exact-active {
  border-color: #436583;
  background: #2b4b6a;
  color: #fff;
  font-weight: 600;
}
.left a.router-link-exact-active svg { color: #b9deff; }
.left a:focus-visible { outline: 2px solid #b9deff; outline-offset: 2px; }
.center { overflow: auto; padding: 20px; background: var(--color-surface); }
.center:has(> :is([data-view="workbench"], .workspace-page)) { overflow: hidden; padding: 0; }
.right {
  overflow: auto;
  padding: 18px clamp(12px, 1vw, 18px);
  border-left: 1px solid var(--color-border);
  background: var(--color-surface);
}
.dock {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  padding: 0 16px;
  border-top: 1px solid var(--color-border);
  background: var(--surface-muted);
}
@media (max-width: 1100px) {
  .shell {
    --shell-left-width: 132px;
    --shell-right-width: 224px;
  }
  .left, .right { padding-inline: 10px; }
  .brand { gap: 6px; font-size: 12px; }
}
</style>
