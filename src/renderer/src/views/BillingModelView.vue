<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ChevronDown, Download, Plus, Save, Trash2 } from '@lucide/vue'
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElEmpty, ElInput, ElInputNumber } from 'element-plus'
import BillingPeriods from '../components/BillingPeriods.vue'
import WorkspacePageHeader from '../components/WorkspacePageHeader.vue'
import { createEmptyBillingPreset, getDetailsStore, RATE_FIELD_KEYS, type BillingPresetDraft, type DetailsStore } from '../stores/details'

const props = defineProps<{ store?: DetailsStore }>()
const store = props.store ?? getDetailsStore()
const clonePreset = (value: BillingPresetDraft): BillingPresetDraft => ({ ...value, model: { ...value.model, periods: [...value.model.periods] } })
const initialPreset = store.presets[0]
const selectedId = ref(initialPreset?.id ?? '')
const draft = ref<BillingPresetDraft>(initialPreset ? clonePreset(initialPreset) : createEmptyBillingPreset())
const rateLabels: Record<(typeof RATE_FIELD_KEYS)[number], string> = { sharpElectricityRate: '尖峰电费', sharpServiceRate: '尖峰服务费', peakElectricityRate: '峰段电费', peakServiceRate: '峰段服务费', flatElectricityRate: '平段电费', flatServiceRate: '平段服务费', valleyElectricityRate: '谷段电费', valleyServiceRate: '谷段服务费' }
const tariffs = [
  { period: 0, label: '尖', name: '尖峰', fields: ['sharpElectricityRate', 'sharpServiceRate'] },
  { period: 1, label: '峰', name: '峰段', fields: ['peakElectricityRate', 'peakServiceRate'] },
  { period: 2, label: '平', name: '平段', fields: ['flatElectricityRate', 'flatServiceRate'] },
  { period: 3, label: '谷', name: '谷段', fields: ['valleyElectricityRate', 'valleyServiceRate'] },
] as const
const rateSummary = (raw: string) => { if (!/^\d+$/.test(raw)) return '--'; const padded = raw.padStart(6, '0'); return `${padded.slice(0, -5).replace(/^0+(?=\d)/, '')}.${padded.slice(-5)}` }
const selected = computed(() => store.presets.find(({ id }) => id === selectedId.value))
watch(selected, (value) => { if (value) draft.value = clonePreset(value) })
onMounted(async () => { if (!store.presets.length) await store.refreshPresets(); selectedId.value = store.presets[0]?.id ?? '' })
const createNew = () => { selectedId.value = ''; draft.value = createEmptyBillingPreset() }
const save = async () => { if (selectedId.value) await store.updatePreset(selectedId.value, draft.value); else if (await store.createPreset(draft.value)) selectedId.value = draft.value.id }
const importFormat = (format: 'json' | 'csv') => store.importPresets(format)
</script>

<template>
  <section
    class="billing-view workspace-page"
    data-view="billing"
  >
    <WorkspacePageHeader title="计费模型" description="管理本地预设，可与平台生效模型对照">
      <template #actions>
        <ElDropdown
          :teleported="false"
          @command="importFormat($event as 'json' | 'csv')"
        >
          <ElButton><Download :size="15" />导入<ChevronDown :size="13" /></ElButton>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem command="json">JSON 导入</ElDropdownItem>
              <ElDropdownItem command="csv">CSV 导入</ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <ElButton @click="createNew"><Plus :size="15" />新建</ElButton>
        <ElButton type="primary" @click="save"><Save :size="15" />保存</ElButton>
      </template>
    </WorkspacePageHeader>
    <div class="workspace-page__split">
      <aside class="workspace-list" aria-labelledby="billing-list-title">
        <header class="workspace-list__header">
          <h2 id="billing-list-title">本地预设</h2>
          <span class="workspace-list__count">{{ store.presets.length }} 个</span>
        </header>
        <div class="workspace-list__items">
          <div
            v-for="item in store.presets"
            :key="item.id"
            class="workspace-list__row"
            :class="{ 'is-selected': item.id === selectedId }"
          >
            <button
              type="button"
              class="workspace-list__item"
              :aria-pressed="item.id === selectedId"
              @click="selectedId = item.id"
            >
              <strong :title="item.name">{{ item.name }}</strong>
              <small>模型编号 {{ item.model.modelCode }}</small>
            </button>
          </div>
          <ElEmpty v-if="!store.presets.length" :image-size="46" description="暂无本地预设" />
        </div>
      </aside>
      <div class="billing-scroll workspace-page__scroll">
        <div class="billing-stack">
          <section class="workspace-card">
            <div class="workspace-card__heading">
              <h2 class="workspace-card__title">预设信息</h2>
              <ElButton
                v-if="selectedId"
                class="delete-preset"
                type="danger"
                text
                @click="store.deletePreset(selectedId)"
              >
                <Trash2 :size="14" />删除
              </ElButton>
            </div>
            <div class="identity">
              <label>预设编号<ElInput v-model="draft.id" /></label>
              <label>预设名称<ElInput v-model="draft.name" /></label>
              <label>模型编号<ElInput v-model="draft.model.modelCode" maxlength="4" /></label>
            </div>
          </section>
          <section class="workspace-card">
            <div class="workspace-card__heading">
              <div>
                <h2 class="workspace-card__title">计费费率</h2>
                <p>输入协议整数值，下方显示换算后的单价（五位小数）。</p>
              </div>
            </div>
            <div class="tariff-grid">
              <section
                v-for="tariff in tariffs"
                :key="tariff.period"
                class="tariff-card"
              >
                <h3><span class="tariff-mark" :data-tariff="tariff.period">{{ tariff.label }}</span>{{ tariff.name }}</h3>
                <div class="rate-fields">
                  <label
                    v-for="key in tariff.fields"
                    :key="key"
                    :data-rate-field="key"
                  >
                    {{ rateLabels[key] }}
                    <ElInput v-model="draft.model[key]">
                      <template #append>协议值</template>
                    </ElInput>
                    <small>{{ rateSummary(draft.model[key]) }} 元/kWh</small>
                  </label>
                </div>
              </section>
            </div>
            <div class="loss-rate">
              <label for="billing-loss">损耗率</label>
              <ElInputNumber
                id="billing-loss"
                v-model="draft.model.lossPercent"
                :min="0"
                :max="100"
              />
              <span>%</span>
            </div>
          </section>
          <section class="workspace-card period-card">
            <div class="workspace-card__heading">
              <div>
                <h2 class="workspace-card__title">半小时时段</h2>
                <p>全天 48 个时段，点击格子切换尖、峰、平、谷。</p>
              </div>
              <div class="period-legend" aria-label="时段图例">
                <span
                  v-for="tariff in tariffs"
                  :key="tariff.period"
                  class="tariff-mark"
                  :data-tariff="tariff.period"
                  :title="tariff.name"
                >{{ tariff.label }}</span>
              </div>
            </div>
            <BillingPeriods v-model="draft.model.periods" />
          </section>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.billing-scroll { container: billing-editor / inline-size; }
.billing-stack { display: grid; max-width: 1200px; gap: var(--workspace-gap); }

.identity {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) minmax(78px, .7fr);
  gap: 10px 14px;
}

.identity label, .rate-fields label {
  display: grid;
  min-width: 0;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 13px;
}

.delete-preset :deep(svg) { margin-right: 5px; }
.tariff-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.tariff-card { min-width: 0; padding: 11px; border: 1px solid var(--border-quiet); border-radius: 7px; background: var(--surface-muted); }
.tariff-card h3 { display: flex; align-items: center; gap: 7px; margin: 0 0 10px; font-size: 14px; }
.rate-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 10px; }
.rate-fields :deep(.el-input-group__append) { padding-inline: 8px; font-size: 12px; }
.rate-fields label small { color: var(--text-workspace); font-size: 12px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.loss-rate { display: flex; align-items: center; gap: 8px; margin-top: 12px; color: var(--text-secondary); font-size: 13px; }
.loss-rate :deep(.el-input-number) { width: 132px; }

.tariff-mark {
  display: inline-grid;
  width: 24px;
  height: 24px;
  place-items: center;
  border: 1px solid var(--border-quiet);
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
}

.tariff-mark[data-tariff="0"] { border-color: #ef9a9a; background: var(--surface-danger); color: var(--text-danger); }
.tariff-mark[data-tariff="1"] { border-color: #e8b05d; background: var(--surface-warning); color: var(--text-warning); }
.tariff-mark[data-tariff="2"] { border-color: var(--accent-outline); background: var(--surface-selected); color: var(--accent-workspace); }
.tariff-mark[data-tariff="3"] { border-color: #78b991; background: var(--surface-success); color: var(--text-success); }
.period-legend { display: flex; align-items: center; gap: 5px; }
.period-card :deep(.billing-periods) { grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 5px; }
.period-card :deep(.billing-periods button) { height: 44px; padding: 2px; border-radius: 6px; cursor: pointer; }
.period-card :deep(.billing-periods button:hover) { box-shadow: inset 0 0 0 1px currentColor; }
.period-card :deep(.billing-periods span) { font-size: 11px; font-variant-numeric: tabular-nums; }
.period-card :deep(.billing-periods strong) { font-size: 13px; }

@container billing-editor (min-width: 730px) {
  .tariff-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .rate-fields { grid-template-columns: minmax(0, 1fr); }
}

@container billing-editor (max-width: 650px) {
  .period-card :deep(.billing-periods) { grid-template-columns: repeat(8, minmax(0, 1fr)); }
}

@container billing-editor (max-width: 570px) {
  .tariff-grid { grid-template-columns: minmax(0, 1fr); }
}

@container billing-editor (max-width: 445px) {
  .identity { gap: 10px; }
  .period-card :deep(.billing-periods) { grid-template-columns: repeat(6, minmax(0, 1fr)); }
}
</style>
