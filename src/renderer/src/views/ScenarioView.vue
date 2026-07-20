<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Plus, Trash2 } from '@lucide/vue'
import { ElButton, ElEmpty, ElMessageBox } from 'element-plus'
import ScenarioForm from '../components/ScenarioForm.vue'
import { cloneScenario, getScenariosStore, createDefaultScenario, type ScenarioDraft, type ScenariosStore } from '../stores/scenarios'
import type { ScenarioTarget } from '../../../core/domain/scenario-fault'

const props = defineProps<{ store?: ScenariosStore; initialScenario?: ScenarioDraft; target?: ScenarioTarget }>()
const store = props.store ?? getScenariosStore()
const target = computed<ScenarioTarget>(() => props.target ?? { pileId: '00000000000000', gunId: '01', pileType: 'DC' })
const selected = ref<ScenarioDraft>(cloneScenario(props.initialScenario ?? createDefaultScenario(target.value.pileType)))
const progress = computed(() => store.progressFor(`${target.value.pileId}:${target.value.gunId}`))
watch(() => props.initialScenario, (value) => { if (value) selected.value = cloneScenario(value) })
onMounted(() => { void store.refreshTemplates() })
async function choose(id: string) { const value = await store.loadTemplate(id); if (value) selected.value = value }
function createNew() { selected.value = createDefaultScenario(target.value.pileType); selected.value.id = `scenario-${Date.now()}`; selected.value.name = '新建充电场景' }
async function remove(id: string) { try { await ElMessageBox.confirm(`确定删除场景模板 ${id}？`, '删除确认', { type: 'warning' }); await store.deleteTemplate(id) } catch { /* canceled */ } }
</script>

<template>
  <section
    class="scenario-view"
    data-view="scenario"
  >
    <aside class="template-list">
      <header>
        <div><h1>场景模板</h1><span>{{ store.templates.length }} 个</span></div><ElButton
          circle
          size="small"
          aria-label="新建场景"
          @click="createNew"
        >
          <Plus :size="15" />
        </ElButton>
      </header>
      <button
        v-for="template in store.templates"
        :key="template.id"
        type="button"
        class="template-row"
        :class="{ selected: template.id === selected.id }"
        @click="choose(template.id)"
      >
        <span><strong>{{ template.name }}</strong><small>{{ template.pileType }} · {{ template.mode }}</small></span><ElButton
          text
          circle
          aria-label="删除场景"
          @click.stop="remove(template.id)"
        >
          <Trash2 :size="14" />
        </ElButton>
      </button>
      <ElEmpty
        v-if="store.templates.length === 0"
        :image-size="48"
        description="暂无场景模板"
      />
    </aside>
    <main class="scenario-editor">
      <div
        v-if="progress"
        class="progress-band"
      >
        <span>当前阶段：{{ progress.currentStage }}</span><span>下一阶段：{{ progress.nextStage || '--' }}</span>
        <span>下周期生效：{{ progress.currentInterval.join('、') || '无' }}</span><span>下单生效：{{ progress.nextOrder.join('、') || '无' }}</span>
      </div>
      <ScenarioForm
        :key="selected.id"
        :store="store"
        :target="target"
        :initial-scenario="selected"
      />
    </main>
  </section>
</template>

<style scoped>
.scenario-view{display:grid;height:100%;min-height:0;grid-template-columns:230px minmax(0,1fr);background:#f7f9fc}.template-list{display:flex;min-height:0;flex-direction:column;gap:5px;padding:14px;border-right:1px solid var(--color-border);background:var(--color-surface)}.template-list header,.template-list header>div,.template-row,.template-row>span{display:flex}.template-list header{align-items:center;justify-content:space-between;margin-bottom:6px}.template-list header>div{align-items:baseline;gap:8px}.template-list h1{margin:0;font-size:16px}.template-list header span,.template-row small{color:var(--color-muted);font-size:11px}.template-row{align-items:center;justify-content:space-between;gap:6px;padding:9px;border:1px solid transparent;border-radius:6px;background:transparent;text-align:left}.template-row:hover,.template-row.selected{border-color:#9bb8e8;background:#eef5ff}.template-row>span{min-width:0;flex-direction:column;gap:3px}.template-row strong{overflow:hidden;font-size:12px;text-overflow:ellipsis;white-space:nowrap}.scenario-editor{min-width:0;overflow:auto;padding:16px;background:var(--color-surface)}.progress-band{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:12px;padding:10px;border:1px solid #b8d0f3;border-radius:6px;background:#eef5ff;color:#315b91;font-size:12px}
</style>
