<script setup lang="ts">
import WorkbenchView from '../views/WorkbenchView.vue'
const nav = [{ to: '/workbench', label: '工作台' }, { to: '/piles', label: '桩配置' }, { to: '/scenarios', label: '场景编排' }, { to: '/billing', label: '计费模型' }, { to: '/platform', label: '平台设置' }, { to: '/orders', label: '订单中心' }, { to: '/protocol', label: '协议日志' }]
</script>
<template>
  <div class="shell">
    <aside data-slot="left-navigation" class="left"><h1 class="brand">云快充桩模拟器</h1><nav><a v-for="item in nav" :key="item.to" :href="'#' + item.to">{{ item.label }}</a></nav><div class="pile-area">桩列表</div></aside>
    <main data-slot="center-router-view" class="center"><WorkbenchView /></main>
    <aside data-slot="right-inspector" class="right"><h2>检查器</h2><p>选择设备查看详情</p></aside>
    <footer data-slot="protocol-dock" class="dock"><strong>协议日志</strong><span>等待实时消息</span></footer>
  </div>
</template>
<style scoped>
.shell { display: grid; grid-template-columns: 220px minmax(500px, 1fr) 280px; grid-template-rows: minmax(0, 1fr) 42px; width: 100%; height: 100%; gap: 1px; background: var(--color-border); }
.left, .right, .center, .dock { background: var(--color-surface); min-width: 0; }
.left { padding: 18px 12px; }.brand { font-size: 16px; font-weight: 700; margin: 0 8px 18px; }.left nav { display: grid; gap: 4px; }.left a { padding: 9px 10px; color: var(--color-muted); text-decoration: none; border-radius: var(--radius); }.pile-area { margin: 24px 8px; color: var(--color-muted); font-size: 13px; }.center { overflow: auto; padding: 20px; }.right { padding: 18px; border-left: 1px solid var(--color-border); }.right h2 { font-size: 16px; margin: 0 0 8px; }.right p { color: var(--color-muted); font-size: 13px; }.dock { grid-column: 1 / -1; display: flex; align-items: center; gap: 18px; padding: 0 16px; border-top: 1px solid var(--color-border); font-size: 13px; }.dock span { color: var(--color-muted); }
</style>
