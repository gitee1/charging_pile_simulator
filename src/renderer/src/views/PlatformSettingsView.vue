<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { ElTag } from 'element-plus'
import ToolSettingsPanel from '../components/ToolSettingsPanel.vue'
import { getDetailsStore, type DetailsStore } from '../stores/details'
const props = defineProps<{ store?: DetailsStore; pileId?: string; platform?: { workAllowed?: boolean; ratedPowerPercent?: number; effectivePowerCapKw?: string; modelCode?: string } }>()
const store = props.store ?? getDetailsStore()
const platform = computed(() => props.platform ?? store.inspector ?? {})
const platformModelCode = computed(() => props.platform?.modelCode ?? store.inspector?.effectiveModelCode ?? '--')
onMounted(() => { if (props.pileId) void store.loadInspector(props.pileId) })
</script>

<template>
  <section
    class="platform-view"
    data-view="platform"
  >
    <header><h1>平台设置</h1><span>平台下发（只读）</span></header>
    <dl>
      <div>
        <dt>工作许可</dt><dd>
          <ElTag :type="platform.workAllowed === false ? 'danger' : 'success'">
            {{ platform.workAllowed === false ? '禁止充电' : '允许充电' }}
          </ElTag>
        </dd>
      </div><div><dt>额定功率比例</dt><dd>{{ platform.ratedPowerPercent ?? '--' }}%</dd></div><div><dt>有效功率上限</dt><dd>{{ platform.effectivePowerCapKw ?? '--' }} kW</dd></div><div><dt>平台计费模型</dt><dd>{{ platformModelCode }}</dd></div>
    </dl>
    <ToolSettingsPanel :store="store" />
  </section>
</template>

<style scoped>
.platform-view{max-width:920px}header{display:flex;align-items:baseline;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--color-border)}h1{margin:0;font-size:16px}header span{color:var(--color-muted);font-size:11px}dl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:16px 0}dl div{padding:10px 14px;border-right:1px solid var(--color-border)}dl div:first-child{padding-left:0}dl div:last-child{border:0}dt{color:var(--color-muted);font-size:10px}dd{margin:6px 0 0;font-size:13px}
</style>
