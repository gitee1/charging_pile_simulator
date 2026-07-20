<script setup lang="ts">
const props = defineProps<{ modelValue: readonly number[] }>()
const emit = defineEmits<{ 'update:modelValue': [value: number[]] }>()
const labels = ['尖', '峰', '平', '谷'] as const
const setPeriod = (index: number) => { const next = [...props.modelValue]; next[index] = ((next[index] ?? 0) + 1) % 4; emit('update:modelValue', next) }
const time = (index: number) => `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`
</script>

<template>
  <div
    class="billing-periods"
    aria-label="48 个半小时计费时段"
  >
    <button
      v-for="(period, index) in modelValue"
      :key="index"
      type="button"
      data-period-slot
      :data-period="period"
      @click="setPeriod(index)"
    >
      <span>{{ time(index) }}</span><strong>{{ labels[period] ?? '平' }}</strong>
    </button>
  </div>
</template>

<style scoped>
.billing-periods{display:grid;grid-template-columns:repeat(12,minmax(46px,1fr));gap:4px}.billing-periods button{display:flex;min-width:0;height:42px;flex-direction:column;align-items:center;justify-content:center;border:1px solid var(--color-border);border-radius:4px;background:#fff;color:var(--color-text)}.billing-periods span{font-size:9px}.billing-periods strong{font-size:12px}.billing-periods button[data-period="0"]{border-color:#ef9a9a;background:#fff1f1;color:#a61b1b}.billing-periods button[data-period="1"]{border-color:#e8b05d;background:#fff8e8;color:#8a5200}.billing-periods button[data-period="2"]{border-color:#78a7e8;background:#eef5ff;color:#24568f}.billing-periods button[data-period="3"]{border-color:#78b991;background:#effaf3;color:#21653b}
</style>
