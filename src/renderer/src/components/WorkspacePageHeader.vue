<script setup lang="ts">
defineProps<{ title: string; description: string }>()
</script>

<template>
  <header class="workspace-page__header">
    <div>
      <h1>{{ title }}</h1>
      <p>{{ description }}</p>
    </div>
    <div
      v-if="$slots.actions"
      class="workspace-page__actions"
    >
      <slot name="actions" />
    </div>
  </header>
</template>
