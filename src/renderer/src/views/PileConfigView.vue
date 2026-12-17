<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { Save, TriangleAlert } from '@lucide/vue'
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElInputNumber, ElMessage, ElMessageBox, ElOption, ElSelect } from 'element-plus'

import { PILE_FIELD_DESCRIPTORS, TWO_WHEEL_FIELD_DESCRIPTORS, createDefaultPileConfig, createDefaultTwoWheelPileConfig, type PileInput, type ProtocolFamily } from '../../../core/domain/pile-fields'
import PileHeader from '../components/PileHeader.vue'
import PileSidebar from '../components/PileSidebar.vue'
import { getPilesStore, type PilesStore } from '../stores/piles'

const props = withDefaults(defineProps<{ store?: PilesStore; create?: boolean }>(), { store: undefined, create: false })
const store = props.store ?? getPilesStore()
const editing = ref(false)
const createMode = ref(Boolean(props.create))
const validationErrors = ref<Record<string, string>>({})
const identityFields = new Set(['pileCode', 'pileType', 'protocolFamily', 'gunCount', 'portCount', 'protocolVersion'])
const defaults = (pileType: 'AC' | 'DC', protocolFamily: ProtocolFamily = 'V16') => ({
  pileCode: '',
  ...(protocolFamily === 'TWO_WHEEL' ? createDefaultTwoWheelPileConfig() : createDefaultPileConfig(pileType)),
  protocolFamily,
}) as Record<string, unknown>
const form = reactive(defaults('DC'))
const activeFields = computed(() => form.protocolFamily === 'TWO_WHEEL' ? TWO_WHEEL_FIELD_DESCRIPTORS : PILE_FIELD_DESCRIPTORS)
const basicFields = new Set([
  'pileCode', 'displayName', 'pileType', 'ratedPowerKw', 'gunCount', 'portCount', 'protocolVersion',
  'programVersion', 'moduleId', 'hardwareVersion', 'softwareId', 'softwareVersion',
])
const connectionFields = new Set([
  'networkType', 'simNumber', 'carrier', 'host', 'port', 'loginTimeout', 'authTimeout', 'signal',
  'heartbeatInterval', 'idleRealtimeInterval', 'chargingRealtimeInterval', 'bmsInterval', 'reconnectDelays',
])
const configSections = computed(() => {
  const fields = activeFields.value
  return [
    { id: 'basic', title: '基础信息', fields: fields.filter(({ key }) => basicFields.has(key)) },
    { id: 'connection', title: '平台连接与上报', fields: fields.filter(({ key }) => connectionFields.has(key)) },
    { id: 'operation', title: '运行策略', fields: fields.filter(({ key }) => !basicFields.has(key) && !connectionFields.has(key)) },
  ]
})

if (createMode.value) store.selectPile(null)

const nonstandardPeriod = computed(() => form.protocolFamily !== 'TWO_WHEEL' && (form.heartbeatInterval !== 10 || form.idleRealtimeInterval !== 300 || form.chargingRealtimeInterval !== 15 || form.bmsInterval !== 15))
const identityDisabledReason = computed(() => store.identityDisabledReason(store.selectedPile))

const OPTION_LABELS: Readonly<Record<string, string>> = {
  AC: '交流桩', DC: '直流桩', SIM: 'SIM 卡', LAN: '局域网', WAN: '广域网', OTHER: '其他',
  V16: '汽车协议 V1.6', TWO_WHEEL: '两轮车协议 5.8.5',
  MOBILE: '中国移动', TELECOM: '中国电信', UNICOM: '中国联通',
  CONTINUE_LOCAL_CHARGING: '断网后继续本地充电', STOP_IMMEDIATELY: '断网后立即停止',
  V16_WAIT_60_SECONDS: '按 V1.6 等待 60 秒', STRICT_IMMEDIATE_FAILURE: '立即判定失败',
  THIRTY_SECOND_THREE_RETRIES: '每 30 秒重试，共 3 次', FIVE_MINUTE_ONCE: '5 分钟后重试 1 次', COMBINED_COMPATIBLE: '兼容组合策略',
}
const optionLabel = (value: string) => OPTION_LABELS[value] ?? value

function resetForm(type: 'AC' | 'DC' = 'DC') {
  Object.assign(form, defaults(type, 'V16'))
  createMode.value = true
  editing.value = false
  validationErrors.value = {}
  store.selectPile(null)
}

function loadSelected() {
  if (createMode.value) return
  const pile = store.selectedPile
  if (!pile) return
  const protocolFamily: ProtocolFamily = pile.protocolFamily === 'TWO_WHEEL' ? 'TWO_WHEEL' : 'V16'
  Object.assign(form, { protocolFamily })
  for (const descriptor of protocolFamily === 'TWO_WHEEL' ? TWO_WHEEL_FIELD_DESCRIPTORS : PILE_FIELD_DESCRIPTORS) {
    const value = pile.config[descriptor.key]
    if (value !== undefined) form[descriptor.key] = Array.isArray(value) ? [...value] : value
  }
  form.pileCode = pile.pileCode
  form.pileType = pile.pileType
  if (protocolFamily === 'TWO_WHEEL') form.portCount = pile.config.portCount ?? pile.gunCount
  else form.gunCount = pile.gunCount || form.gunCount
  editing.value = true
  validationErrors.value = {}
}

watch(() => store.selectedPileCode, loadSelected, { immediate: true })
watch(() => props.create, (value) => {
  if (value) resetForm()
  else {
    createMode.value = false
    loadSelected()
  }
})
async function initialize() {
  await store.refresh()
  if (createMode.value) {
    store.selectPile(null)
    editing.value = false
  }
}
onMounted(() => { void initialize() })

function changePileType(type: 'AC' | 'DC') {
  form.pileType = type
  form.ratedPowerKw = createDefaultPileConfig(type).ratedPowerKw
}

function changeProtocolFamily(protocolFamily: ProtocolFamily) {
  const pileCode = String(form.pileCode ?? '')
  const pileType = form.pileType === 'AC' ? 'AC' : 'DC'
  Object.assign(form, { ...defaults(pileType, protocolFamily), pileCode })
  validationErrors.value = {}
}

function handlePileSelect() {
  createMode.value = false
}

function listText(key: string): string {
  const value = form[key]
  return Array.isArray(value) ? value.join(', ') : String(value ?? '')
}

function setNumberList(key: string, value: string) {
  form[key] = value.split(/[,，\s]+/).filter(Boolean).map(Number)
}

async function submit() {
  validationErrors.value = {}
  const protocolFamily: ProtocolFamily = form.protocolFamily === 'TWO_WHEEL' ? 'TWO_WHEEL' : 'V16'
  const fields = protocolFamily === 'TWO_WHEEL' ? TWO_WHEEL_FIELD_DESCRIPTORS : PILE_FIELD_DESCRIPTORS
  const candidate = Object.fromEntries(fields.map(({ key }) => [key, Array.isArray(form[key]) ? [...form[key] as unknown[]] : form[key]])) as Record<string, unknown>
  if (protocolFamily === 'TWO_WHEEL') candidate.protocolFamily = protocolFamily
  const existingQrLinks = store.selectedPile?.config.gunQrCodeLinks
  candidate.gunQrCodeLinks = editing.value && existingQrLinks && typeof existingQrLinks === 'object' && !Array.isArray(existingQrLinks)
    ? Object.fromEntries(Object.entries(existingQrLinks).filter(([key, value]) => /^\d{2}$/.test(key) && typeof value === 'string'))
    : {}
  const existingGunDisplayNames = store.selectedPile?.config.gunDisplayNames
  candidate.gunDisplayNames = editing.value && existingGunDisplayNames && typeof existingGunDisplayNames === 'object' && !Array.isArray(existingGunDisplayNames)
    ? Object.fromEntries(Object.entries(existingGunDisplayNames).filter(([key, value]) => /^\d{2}$/.test(key) && typeof value === 'string'))
    : {}

  const errors: Record<string, string> = {}
  if (protocolFamily === 'TWO_WHEEL') {
    if (!/^\d{16}$/.test(String(candidate.pileCode ?? ''))) errors.pileCode = '两轮桩号（主板编号）必须是 16 位数字'
  } else {
    if (!/^\d{14}$/.test(String(candidate.pileCode ?? ''))) errors.pileCode = '桩号必须是 14 位数字'
    if (!/^\d{1,12}(?:\.\d{1,3})?$/.test(String(candidate.ratedPowerKw ?? '')) || !/[1-9]/.test(String(candidate.ratedPowerKw ?? ''))) errors.ratedPowerKw = '额定功率必须大于 0，最多 3 位小数'
  }
  if (!Array.isArray(candidate.reconnectDelays) || candidate.reconnectDelays.some((value) => !Number.isInteger(value) || value < 1 || value > 300)) errors.reconnectDelays = '重连退避必须为 1 到 300 的整数列表'
  if (protocolFamily === 'TWO_WHEEL') {
    if (!/^\d{20}$/.test(String(candidate.simNumber ?? ''))) errors.simNumber = '两轮协议 SIM 卡号必须是 20 位数字'
    if (!/^\d{16}$/.test(String(candidate.moduleId ?? ''))) errors.moduleId = '模块编号必须是 16 位数字'
    if (!/^[\x20-\x7e]{1,8}$/.test(String(candidate.hardwareVersion ?? ''))) errors.hardwareVersion = '硬件版本必须是 1 到 8 位可打印 ASCII'
    if (!/^[\x20-\x7e]{1,8}$/.test(String(candidate.softwareId ?? ''))) errors.softwareId = '软件编号必须是 1 到 8 位可打印 ASCII'
  }
  if (Object.keys(errors).length > 0) {
    validationErrors.value = errors
    return false
  }
  const originalCode = store.selectedPile?.pileCode
  const result = editing.value && originalCode ? await store.updatePile(originalCode, candidate as unknown as PileInput) : await store.createPile(candidate as unknown as PileInput)
  if (result !== null) ElMessage.success(editing.value ? '配置已保存，等待快照刷新' : '充电桩已创建，等待快照刷新')
  return result !== null
}

async function copyPile(pileCode: string, newPileCode: string) {
  await store.copyPile(pileCode, newPileCode)
}

async function importConfiguration(format: 'json' | 'csv') {
  const result = await store.importConfiguration(format)
  if (result && typeof result === 'object' && 'canceled' in result && result.canceled) {
    ElMessage.info('已取消导入')
    return
  }
  if (store.error.includes('桩号已存在')) {
    try {
      await ElMessageBox.confirm('导入内容包含重复桩号，确认后将由配置服务处理替换。是否继续？', '重复桩号确认', { type: 'warning', confirmButtonText: '继续导入', cancelButtonText: '取消' })
      await store.importConfiguration(format, true)
    } catch { /* canceled */ }
  }
}

async function exportConfiguration() {
  const result = await store.exportConfiguration(true)
  if (result === false || (result && typeof result === 'object' && 'canceled' in result && result.canceled)) ElMessage.info('已取消导出')
}
</script>

<template>
  <section
    class="pile-config-view workspace-page"
    data-view="pile-config"
  >
    <PileHeader
      :store="store"
      title="桩配置"
      description="管理充电桩信息、平台连接与运行策略"
      @create="resetForm()"
      @import="importConfiguration"
      @export="exportConfiguration"
    />
    <div class="workspace-page__split">
      <PileSidebar
        :store="store"
        @create="resetForm()"
        @copy="copyPile"
        @select="handlePileSelect"
      />
      <section class="config-editor" aria-labelledby="pile-editor-title">
        <header class="editor-title">
          <div>
            <h2 id="pile-editor-title">{{ editing ? `编辑 ${store.selectedPile?.pileCode ?? ''}` : '新建充电桩' }}</h2>
            <p>{{ editing ? '修改后由最新运行快照更新界面' : '填写设备身份、平台连接与运行策略' }}</p>
          </div>
          <ElButton
            type="primary"
            :loading="store.busy"
            @click="submit"
          >
            <Save :size="16" />保存配置
          </ElButton>
        </header>
        <div class="config-scroll workspace-page__scroll">
          <ElAlert
            v-if="store.error"
            :title="store.error"
            type="error"
            show-icon
            :closable="false"
          />
          <ElAlert
            v-if="identityDisabledReason"
            :title="identityDisabledReason"
            type="warning"
            show-icon
            :closable="false"
          />
          <ElAlert
            v-if="nonstandardPeriod"
            type="warning"
            :closable="false"
          >
            <template #title>
              <span class="warning-title"><TriangleAlert :size="15" />当前上报周期偏离协议标准值，仅建议用于非标准平台联调</span>
            </template>
          </ElAlert>
          <ElForm
            class="config-form"
            label-position="top"
            @submit.prevent="submit"
          >
            <section
              v-for="group in configSections"
              :key="group.id"
              class="workspace-card"
            >
              <div class="workspace-card__heading">
                <h3 class="workspace-card__title">{{ group.title }}</h3>
              </div>
              <div class="config-fields">
                <ElFormItem
                  v-if="group.id === 'basic'"
                  label="协议族"
                  :error="validationErrors.protocolFamily"
                  data-field="protocolFamily"
                >
                  <ElSelect
                    :model-value="form.protocolFamily as string"
                    :disabled="Boolean(identityDisabledReason)"
                    @update:model-value="changeProtocolFamily($event as ProtocolFamily)"
                  >
                    <ElOption
                      v-for="option in ['V16', 'TWO_WHEEL']"
                      :key="option"
                      :label="optionLabel(option)"
                      :value="option"
                    />
                  </ElSelect>
                </ElFormItem>
                <ElFormItem
                  v-for="field in group.fields"
                  :key="field.key"
                  :label="field.label"
                  :error="validationErrors[field.key]"
                  :data-field="field.key"
                  :class="`field-${field.key}`"
                >
                  <ElSelect
                    v-if="field.control === 'select'"
                    :model-value="form[field.key] as string"
                    :disabled="identityFields.has(field.key) && Boolean(identityDisabledReason)"
                    @update:model-value="field.key === 'pileType' ? changePileType($event as 'AC' | 'DC') : form[field.key] = $event"
                  >
                    <ElOption
                      v-for="option in field.options"
                      :key="option"
                      :label="optionLabel(option)"
                      :value="option"
                    />
                  </ElSelect>
                  <ElInputNumber
                    v-else-if="field.control === 'number'"
                    v-model="form[field.key] as number"
                    :min="field.range?.[0]"
                    :max="field.range?.[1]"
                    :disabled="identityFields.has(field.key) && Boolean(identityDisabledReason)"
                    controls-position="right"
                  />
                  <ElInput
                    v-else-if="field.control === 'number-list'"
                    :model-value="listText(field.key)"
                    placeholder="例如：1, 2, 5, 10, 30"
                    @update:model-value="setNumberList(String(field.key), String($event))"
                  />
                  <ElInput
                    v-else
                    v-model="form[field.key] as string"
                    :maxlength="field.key === 'pileCode' ? (form.protocolFamily === 'TWO_WHEEL' ? 16 : 14) : field.range?.[1]"
                    :disabled="identityFields.has(field.key) && Boolean(identityDisabledReason)"
                    :placeholder="field.key === 'pileCode' ? (form.protocolFamily === 'TWO_WHEEL' ? '16 位数字主板编号' : '14 位数字桩号') : undefined"
                  />
                </ElFormItem>
              </div>
            </section>
          </ElForm>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.pile-config-view { --workspace-list-width: clamp(208px, 16.5vw, 284px); }

.config-editor {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
}

.editor-title {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding: 14px var(--workspace-gutter) 12px;
  border-bottom: 1px solid var(--color-border);
}

.editor-title h2 {
  margin: 0;
  font-size: 18px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.editor-title p { margin: 4px 0 0; color: var(--text-secondary); font-size: 13px; }
.editor-title :deep(.el-button) { min-height: 34px; }
.editor-title :deep(.el-button svg) { margin-right: 5px; }

.config-scroll { container: pile-fields / inline-size; padding-block: var(--workspace-gap); }
.config-scroll > :deep(.el-alert) { margin-bottom: 10px; }
.config-scroll :deep(.el-alert__title) { line-height: 1.5; }
.warning-title { display: flex; align-items: center; gap: 6px; }
.warning-title svg { flex: none; }

.config-form { display: grid; gap: var(--workspace-gap); }
.config-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px 14px;
}

.config-fields :deep(.el-form-item) { min-width: 0; margin: 0; }
.config-fields :deep(.el-form-item__label) { height: auto; margin-bottom: 6px; line-height: 1.4; }
.config-fields :deep(.el-form-item__error) { position: static; flex-basis: 100%; padding-top: 5px; line-height: 1.4; }
.config-fields :deep(.el-select), .config-fields :deep(.el-input-number) { width: 100%; }
.field-host, .field-reconnectDelays { grid-column: span 2; }

@container pile-fields (max-width: 620px) {
  .config-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@container pile-fields (max-width: 335px) {
  .config-fields { grid-template-columns: minmax(0, 1fr); }
  .field-host, .field-reconnectDelays { grid-column: auto; }
}
</style>
