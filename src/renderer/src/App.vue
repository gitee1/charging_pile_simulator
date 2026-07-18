<script setup lang="ts">import { onBeforeUnmount, onMounted } from 'vue'; import AppShell from './layout/AppShell.vue'; import { getAppStore } from './stores/app-singleton'; const appStore = getAppStore(); onMounted(() => { void appStore?.start() }); onBeforeUnmount(() => { void appStore?.stop() })</script>
<template><AppShell /></template>
