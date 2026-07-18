<script setup lang="ts">import { drawersStore as drawers } from '../stores/drawers'</script>
<template><div data-drawer-state aria-live="polite"><template v-if="drawers.current"><span>{{ drawers.current.kind === 'scenario' ? '场景抽屉' : '故障抽屉' }}：{{ drawers.current.target }}</span><button type="button" @click="drawers.close">关闭</button></template></div></template>
