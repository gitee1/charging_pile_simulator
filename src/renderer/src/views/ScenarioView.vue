<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Plus, Trash2 } from '@lucide/vue'
import { ElButton, ElEmpty, ElMessageBox } from 'element-plus'
import ScenarioForm from '../components/ScenarioForm.vue'
import WorkspacePageHeader from '../components/WorkspacePageHeader.vue'
import { cloneScenario, getScenariosStore, createDefaultScenario, type ScenarioDraft, type ScenariosStore } from '../stores/scenarios'
import type { ScenarioTarget } from '../../../core/domain/scenario-fault'

const props = defineProps<{ store?: ScenariosStore; initialScenario?: ScenarioDraft; target?: ScenarioTarget }>()
const store = props.store ?? getScenariosStore()
const target = computed<ScenarioTarget>(() => props.target ?? { pileId: '00000000000000', gunId: '01', pileType: 'DC' })
const selected = ref<ScenarioDraft>(cloneScenario(props.initialScenario ?? createDefaultScenario(target.value.pileType)))
const progress = computed(() => store.progressFor(`${target.value.pileId}:${target.value.gunId}`))
const pileTypeLabels: Record<ScenarioDraft['pileType'], string> = { AC: '交流桩', DC: '直流桩', BOTH: '交流 / 直流桩' }
const modeLabels: Record<ScenarioDraft['mode'], string> = { AUTO: '自动推进', MANUAL: '手动推进' }
watch(() => props.initialScenario, (value) => { if (value) selected.value = cloneScenario(value) })
onMounted(() => { void store.refreshTemplates() })
async function choose(id: string) { const value = await store.loadTemplate(id); if (value) selected.value = value }
function createNew() { selected.value = createDefaultScenario(target.value.pileType); selected.value.id = `scenario-${Date.now()}`; selected.value.name = '新建充电场景' }
async function remove(id: string) { try { await ElMessageBox.confirm(`确定删除场景模板 ${id}？`, '删除确认', { type: 'warning' }); await store.deleteTemplate(id) } catch { /* canceled */ } }
</script>

<template>
  <section
    class="scenario-view workspace-page"
    data-view="scenario"
  >
    <WorkspacePageHeader title="场景编排" description="配置充电参数、阶段推进和结束条件">
      <template #actions>
        <ElButton type="primary" @click="createNew">
          <Plus :size="16" />新建场景
        </ElButton>
      </template>
    </WorkspacePageHeader>
    <div class="workspace-page__split">
      <aside class="workspace-list" aria-labelledby="scenario-list-title">
        <header class="workspace-list__header">
          <h2 id="scenario-list-title">场景模板</h2>
          <span class="workspace-list__count">{{ store.templates.length }} 个</span>
        </header>
        <div class="workspace-list__items">
          <div
            v-for="template in store.templates"
            :key="template.id"
            class="workspace-list__row"
            :class="{ 'is-selected': template.id === selected.id }"
          >
            <button
              type="button"
              class="workspace-list__item"
              :aria-pressed="template.id === selected.id"
              @click="choose(template.id)"
            >
              <strong :title="template.name">{{ template.name }}</strong>
              <small>{{ pileTypeLabels[template.pileType] }} · {{ modeLabels[template.mode] }}</small>
            </button>
            <ElButton
              class="template-delete"
              text
              circle
              :aria-label="`删除场景 ${template.name}`"
              @click="remove(template.id)"
            >
              <Trash2 :size="14" />
            </ElButton>
          </div>
          <ElEmpty
            v-if="store.templates.length === 0"
            :image-size="46"
            description="暂无场景模板"
          />
        </div>
      </aside>
      <div class="scenario-editor">
        <dl v-if="progress" class="progress-band workspace-card">
          <div><dt>当前阶段</dt><dd>{{ progress.currentStage }}</dd></div>
          <div><dt>下一阶段</dt><dd>{{ progress.nextStage || '--' }}</dd></div>
          <div><dt>下周期生效</dt><dd>{{ progress.currentInterval.join('、') || '无' }}</dd></div>
          <div><dt>下单生效</dt><dd>{{ progress.nextOrder.join('、') || '无' }}</dd></div>
        </dl>
        <ScenarioForm
          :key="selected.id"
          :store="store"
          :target="target"
          :initial-scenario="selected"
          page-layout
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.template-delete {
  flex: none;
  margin-right: 4px;
  color: var(--text-secondary);
}

.template-delete:hover { color: var(--text-danger); }

.scenario-editor {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  gap: var(--workspace-gap);
  padding: var(--workspace-gutter);
}

.progress-band {
  display: grid;
  flex: none;
  grid-template-columns: repeat(auto-fit, minmax(138px, 1fr));
  gap: 10px 16px;
  margin: 0;
}

.progress-band dt { color: var(--text-secondary); font-size: 12px; }
.progress-band dd { margin: 4px 0 0; font-weight: 600; overflow-wrap: anywhere; }
</style>
