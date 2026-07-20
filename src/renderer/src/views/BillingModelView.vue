<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Download, Plus, Save, Trash2 } from '@lucide/vue'
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElEmpty, ElInput, ElInputNumber } from 'element-plus'
import BillingPeriods from '../components/BillingPeriods.vue'
import { createEmptyBillingPreset, getDetailsStore, RATE_FIELD_KEYS, type BillingPresetDraft, type DetailsStore } from '../stores/details'

const props = defineProps<{ store?: DetailsStore }>()
const store = props.store ?? getDetailsStore()
const clonePreset = (value: BillingPresetDraft): BillingPresetDraft => ({ ...value, model: { ...value.model, periods: [...value.model.periods] } })
const initialPreset = store.presets[0]
const selectedId = ref(initialPreset?.id ?? '')
const draft = ref<BillingPresetDraft>(initialPreset ? clonePreset(initialPreset) : createEmptyBillingPreset())
const rateLabels: Record<(typeof RATE_FIELD_KEYS)[number], string> = { sharpElectricityRate: '尖峰电费', sharpServiceRate: '尖峰服务费', peakElectricityRate: '峰段电费', peakServiceRate: '峰段服务费', flatElectricityRate: '平段电费', flatServiceRate: '平段服务费', valleyElectricityRate: '谷段电费', valleyServiceRate: '谷段服务费' }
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
    class="billing-view"
    data-view="billing"
  >
    <header>
      <div><h1>计费模型</h1><span>本地预设，可与平台生效模型对照</span></div><div>
        <ElDropdown
          :teleported="false"
          @command="importFormat($event as 'json' | 'csv')"
        >
          <ElButton><Download :size="15" />导入</ElButton>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem command="json">
                JSON 导入
              </ElDropdownItem>
              <ElDropdownItem command="csv">
                CSV 导入
              </ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown><ElButton @click="createNew">
          <Plus :size="15" />新建
        </ElButton><ElButton
          type="primary"
          @click="save"
        >
          <Save :size="15" />保存
        </ElButton>
      </div>
    </header>
    <div class="billing-body">
      <aside>
        <button
          v-for="item in store.presets"
          :key="item.id"
          type="button"
          :class="{ selected: item.id === selectedId }"
          @click="selectedId = item.id"
        >
          <strong>{{ item.name }}</strong><small>{{ item.model.modelCode }}</small>
        </button><ElEmpty
          v-if="!store.presets.length"
          :image-size="46"
          description="暂无本地预设"
        />
      </aside>
      <main>
        <div class="identity">
          <label>预设编号<ElInput v-model="draft.id" /></label><label>预设名称<ElInput v-model="draft.name" /></label><label>模型编号<ElInput
            v-model="draft.model.modelCode"
            maxlength="4"
          /></label><ElButton
            v-if="selectedId"
            type="danger"
            text
            @click="store.deletePreset(selectedId)"
          >
            <Trash2 :size="14" />删除
          </ElButton>
        </div>
        <section>
          <h2>费率（元 / kWh，协议五位小数）</h2><div class="rate-grid">
            <label
              v-for="key in RATE_FIELD_KEYS"
              :key="key"
              :data-rate-field="key"
            ><span>{{ rateLabels[key] }}<small>{{ rateSummary(draft.model[key]) }} 元/kWh</small></span><ElInput v-model="draft.model[key]"><template #append>协议值</template></ElInput></label><label>损耗率<ElInputNumber
              v-model="draft.model.lossPercent"
              :min="0"
              :max="100"
            /><span>%</span></label>
          </div>
        </section>
        <section><h2>半小时时段</h2><BillingPeriods v-model="draft.model.periods" /></section>
      </main>
    </div>
  </section>
</template>

<style scoped>
.billing-view{display:flex;height:100%;min-height:0;flex-direction:column}header,.identity,.rate-grid label{display:flex;align-items:center}header{justify-content:space-between;padding-bottom:12px;border-bottom:1px solid var(--color-border)}header>div:first-child{display:flex;align-items:baseline;gap:10px}h1,h2{margin:0}h1{font-size:16px}h2{margin-bottom:10px;font-size:13px}header span{color:var(--color-muted);font-size:11px}.billing-body{display:grid;min-height:0;flex:1;grid-template-columns:200px minmax(0,1fr)}aside{padding:12px 10px 12px 0;border-right:1px solid var(--color-border)}aside button{display:flex;width:100%;justify-content:space-between;padding:9px;border:1px solid transparent;border-radius:5px;background:#fff;text-align:left}aside button.selected{border-color:#9bb8e8;background:#eef5ff}aside small{color:var(--color-muted)}main{overflow:auto;padding:16px}main section{margin-top:18px}.identity{gap:10px}.identity label{display:grid;gap:5px;color:var(--color-muted);font-size:10px}.identity label:nth-child(2){flex:1}.rate-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px 14px}.rate-grid label{gap:8px;color:var(--color-muted);font-size:11px}.rate-grid label>span:first-child{display:flex;min-width:104px;flex-direction:column;gap:2px}.rate-grid small{color:var(--color-text);font-size:9px}.rate-grid label :deep(.el-input){flex:1}.rate-grid label>span{color:var(--color-muted)}header :deep(svg),.identity :deep(svg){margin-right:4px}
</style>
