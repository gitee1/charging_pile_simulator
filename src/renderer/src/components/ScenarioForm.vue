<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { Pause, Play, Save, SkipForward } from '@lucide/vue'
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElInputNumber, ElMessageBox, ElRadioButton, ElRadioGroup, ElSelect, ElOption } from 'element-plus'
import BmsFields from './BmsFields.vue'
import { cloneScenario, createDefaultBms, createDefaultScenario, type ScenarioDraft, type ScenariosStore } from '../stores/scenarios'
import type { ScenarioTarget } from '../../../core/domain/scenario-fault'

const props = defineProps<{ store: ScenariosStore; target: ScenarioTarget; initialScenario?: ScenarioDraft; pageLayout?: boolean }>()
const emit = defineEmits<{ 'mode-change': [value: 'AUTO' | 'MANUAL'] }>()
const form = reactive<ScenarioDraft>(cloneScenario(props.initialScenario ?? createDefaultScenario(props.target.pileType)))
const scope = ref<'CURRENT_GUN' | 'ALL_SAME_TYPE'>('CURRENT_GUN')
const validationError = ref('')
watch(() => props.initialScenario, (value) => { if (value) Object.assign(form, cloneScenario(value)) })
watch(() => form.mode, (value) => emit('mode-change', value))

function changePileType(value: 'AC' | 'DC' | 'BOTH') {
  form.pileType = value
  form.bms = value === 'AC' ? null : (form.bms ?? createDefaultBms())
}
function validate(): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(form.id)) validationError.value = '场景 ID 格式不正确'
  else if (!form.name.trim() || form.name.length > 80) validationError.value = '场景名称必须为 1 到 80 个字符'
  else if (!/^[0-9]+(?:\.[0-9]{1,3})?$/.test(form.powerKw) || !/[1-9]/.test(form.powerKw)) validationError.value = '充电功率必须为正数，最多 3 位小数'
  else if (form.pileType === 'AC' ? form.bms !== null : form.bms === null) validationError.value = '交流场景不含 BMS，直流或混合场景必须填写 BMS'
  else if (form.initialSoc > form.targetSoc) validationError.value = '目标 SOC 不能小于初始 SOC'
  else validationError.value = ''
  return !validationError.value
}
async function save() { if (!validate()) return false; return props.store.saveTemplate(cloneScenario(form)) }
async function apply() {
  if (!validate()) return false
  if (scope.value === 'ALL_SAME_TYPE') {
    try { await ElMessageBox.confirm('将场景应用到全部同类型充电枪，是否继续？', '批量应用确认', { type: 'warning', confirmButtonText: '应用', cancelButtonText: '取消' }) } catch { return false }
  }
  if (!props.store.templates.some(({ id }) => id === form.id) && !await save()) return false
  return props.store.applyScenario(props.target, form.id, scope.value)
}
defineExpose({ form, scope, save, apply, changePileType })
</script>

<template>
  <ElForm
    class="scenario-form"
    :class="{ 'scenario-form--page': pageLayout }"
    label-position="top"
  >
    <div class="scenario-fields">
      <ElAlert
        v-if="validationError || store.error"
        :title="validationError || store.error"
        type="error"
        show-icon
        :closable="false"
      />
      <section class="form-section" :class="{ 'workspace-card': pageLayout }">
        <h2 v-if="pageLayout" class="workspace-card__title">模板信息与推进方式</h2>
        <div class="form-grid">
          <ElFormItem
            label="场景 ID"
            data-scenario-field="id"
          >
            <ElInput
              v-model="form.id"
              maxlength="64"
            />
          </ElFormItem>
          <ElFormItem
            label="场景名称"
            data-scenario-field="name"
          >
            <ElInput
              v-model="form.name"
              maxlength="80"
            />
          </ElFormItem>
          <ElFormItem
            label="适用桩型"
            data-scenario-field="pileType"
          >
            <ElSelect
              :model-value="form.pileType"
              @update:model-value="changePileType"
            >
              <ElOption
                label="交流桩"
                value="AC"
              /><ElOption
                label="直流桩"
                value="DC"
              /><ElOption
                label="两者"
                value="BOTH"
              />
            </ElSelect>
          </ElFormItem>
        </div>
        <div class="segmented-row">
          <ElFormItem
            label="推进模式"
            data-scenario-field="mode"
          >
            <ElRadioGroup v-model="form.mode">
              <ElRadioButton value="AUTO">
                自动推进
              </ElRadioButton><ElRadioButton value="MANUAL">
                手动推进
              </ElRadioButton>
            </ElRadioGroup>
          </ElFormItem>
          <ElFormItem
            label="功率模式"
            data-scenario-field="powerMode"
          >
            <ElRadioGroup v-model="form.powerMode">
              <ElRadioButton value="POWER">
                指定功率
              </ElRadioButton><ElRadioButton value="VOLTAGE_CURRENT">
                电压 × 电流
              </ElRadioButton>
            </ElRadioGroup>
          </ElFormItem>
          <ElFormItem
            label="模拟倍率"
            data-scenario-field="speed"
          >
            <ElRadioGroup v-model="form.speed">
              <ElRadioButton :value="1">
                1×
              </ElRadioButton><ElRadioButton :value="10">
                10×
              </ElRadioButton><ElRadioButton :value="60">
                60×
              </ElRadioButton><ElRadioButton :value="3600">
                3600×
              </ElRadioButton>
            </ElRadioGroup>
          </ElFormItem>
        </div>
      </section>
      <section class="form-section" :class="{ 'workspace-card': pageLayout }">
        <h2 v-if="pageLayout" class="workspace-card__title">充电参数与结束条件</h2>
        <div class="form-grid metrics">
          <ElFormItem
            label="充电功率 (kW)"
            data-scenario-field="powerKw"
          >
            <ElInput
              v-model="form.powerKw"
              inputmode="decimal"
            />
          </ElFormItem>
          <ElFormItem
            label="输出电压 (V)"
            data-scenario-field="voltageV"
          >
            <ElInput
              v-model="form.voltageV"
              inputmode="decimal"
            />
          </ElFormItem>
          <ElFormItem
            label="输出电流 (A)"
            data-scenario-field="currentA"
          >
            <ElInput
              v-model="form.currentA"
              inputmode="decimal"
            />
          </ElFormItem>
          <ElFormItem
            label="电池容量 (kWh)"
            data-scenario-field="batteryCapacityKwh"
          >
            <ElInput
              v-model="form.batteryCapacityKwh"
              inputmode="decimal"
            />
          </ElFormItem>
          <ElFormItem
            label="电池最高温度 (°C)"
            data-scenario-field="batteryTemperatureCelsius"
          >
            <ElInputNumber
              v-model="form.batteryTemperatureCelsius"
              :min="-50"
              :max="200"
              controls-position="right"
            />
          </ElFormItem>
          <ElFormItem
            label="初始 SOC (%)"
            data-scenario-field="initialSoc"
          >
            <ElInputNumber
              v-model="form.initialSoc"
              :min="0"
              :max="100"
              controls-position="right"
            />
          </ElFormItem>
          <ElFormItem
            label="目标 SOC (%)"
            data-scenario-field="targetSoc"
          >
            <ElInputNumber
              v-model="form.targetSoc"
              :min="0"
              :max="100"
              controls-position="right"
            />
          </ElFormItem>
          <ElFormItem
            label="实时上报周期 (秒)"
            data-scenario-field="realtimeReportIntervalSeconds"
          >
            <ElInputNumber
              v-model="form.realtimeReportIntervalSeconds"
              :min="1"
              :max="300"
              controls-position="right"
            />
          </ElFormItem>
        </div>
        <ElFormItem
          label="结束条件"
          data-scenario-field="endCondition"
        >
          <ElRadioGroup v-model="form.endCondition">
            <ElRadioButton value="NONE">
              不自动停止
            </ElRadioButton><ElRadioButton value="SOC">
              SOC
            </ElRadioButton><ElRadioButton value="ENERGY">
              电量
            </ElRadioButton><ElRadioButton value="AMOUNT">
              金额
            </ElRadioButton><ElRadioButton value="DURATION">
              时长
            </ElRadioButton>
          </ElRadioGroup>
        </ElFormItem>
        <ElFormItem
          v-if="form.endCondition !== 'NONE'"
          label="结束目标"
          data-scenario-field="endTarget"
        >
          <ElInput
            v-model="form.endTarget"
            inputmode="decimal"
          />
        </ElFormItem>
      </section>
      <section v-if="form.bms" class="form-section" :class="{ 'workspace-card': pageLayout }">
        <h2 v-if="pageLayout" class="workspace-card__title">BMS 参数</h2>
        <BmsFields v-model="form.bms" />
      </section>
    </div>
    <div class="form-actions" :class="{ 'workspace-card': pageLayout }">
      <ElFormItem label="作用范围">
        <ElRadioGroup v-model="scope">
          <ElRadioButton value="CURRENT_GUN">
            当前枪
          </ElRadioButton><ElRadioButton value="ALL_SAME_TYPE">
            全部同类型枪
          </ElRadioButton>
        </ElRadioGroup>
      </ElFormItem>
      <div class="commands">
        <div class="command-group">
          <ElButton
            data-testid="scenario-save"
            @click="save"
          >
            <Save :size="15" />保存模板
          </ElButton>
          <ElButton
            type="primary"
            data-testid="scenario-apply"
            @click="apply"
          >
            <Play :size="15" />应用场景
          </ElButton>
        </div>
        <div class="command-group">
          <ElButton @click="store.pause(target.pileId)">
            <Pause :size="15" />暂停
          </ElButton>
          <ElButton @click="store.resume(target.pileId)">
            <Play :size="15" />继续
          </ElButton>
          <ElButton
            v-if="form.mode === 'MANUAL'"
            @click="store.nextStage(target.pileId, target.gunId)"
          >
            <SkipForward :size="15" />下一阶段
          </ElButton>
        </div>
      </div>
    </div>
  </ElForm>
</template>

<style scoped>
.scenario-form {
  container: scenario-form / inline-size;
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 10px;
}

.scenario-fields, .form-section, .command-group { display: contents; }
.form-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 12px; }
.segmented-row { display: flex; flex-wrap: wrap; gap: 12px; }
.segmented-row :deep(.el-form-item) { margin-bottom: 4px; }
.metrics :deep(.el-input-number), .form-grid :deep(.el-select) { width: 100%; }
.form-actions {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  background: var(--color-surface);
}

.form-actions :deep(.el-form-item) { margin: 0; }
.commands { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.commands :deep(.el-button) { margin: 0; }
.commands :deep(svg) { margin-right: 4px; }

.scenario-form--page { min-height: 0; flex: 1; gap: var(--workspace-gap); }
.scenario-form--page .scenario-fields {
  display: grid;
  min-height: 0;
  flex: 1;
  align-content: start;
  gap: var(--workspace-gap);
  overflow: auto;
  padding-right: 4px;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}

.scenario-form--page .form-section { display: block; }
.scenario-form--page .workspace-card__title { margin-bottom: 14px; }
.scenario-form--page .segmented-row { gap: 12px 20px; }
.scenario-form--page :deep(.el-form-item__label) { height: auto; margin-bottom: 6px; line-height: 1.4; }
.scenario-form--page .form-section > :deep(.el-form-item:last-child) { margin-bottom: 0; }
.scenario-form--page .form-actions { flex: none; flex-wrap: wrap; padding: 12px 14px; }
.scenario-form--page .command-group { display: flex; min-width: 0; flex-wrap: wrap; gap: 6px; }
.scenario-form--page .commands :deep(.el-button) { min-height: 34px; }

@container scenario-form (max-width: 540px) {
  .scenario-form--page .form-grid, .scenario-form--page :deep(.bms-grid) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container scenario-form (max-width: 420px) {
  .scenario-form--page .commands :deep(.el-button) { padding-inline: 9px; }
  .scenario-form--page .segmented-row { column-gap: 12px; }
  .scenario-form--page .segmented-row :deep(.el-radio-button__inner) { padding-inline: 10px; }
}

@container scenario-form (max-width: 400px) {
  .form-actions { align-items: stretch; flex-direction: column; }
  .commands { justify-content: flex-start; }
}
</style>
