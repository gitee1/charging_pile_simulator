<script lang="ts">
import { CHARGING_ABORT_REASONS, PROTOCOL_STOP_REASONS, STARTUP_FAILURE_REASONS } from '../../../core/domain/scenario-fault'

export const FAULT_TYPES = [
  'START_FAILURE', 'CHARGING_ABORT', 'EMERGENCY_STOP', 'BMS_TIMEOUT', 'CRC_CORRUPTION', 'SPLIT_WRITE', 'MERGE_FRAME',
  'OMIT_FRAME', 'PLATFORM_RESPONSE_DELAY', 'BILL_DELAY', 'DUPLICATE_BILL', 'WRONG_TRANSACTION_ID', 'WRONG_STOP_REASON', 'ILLEGAL_PERIOD_TOTALS',
] as const
export const START_FAILURE_OPTIONS = [...STARTUP_FAILURE_REASONS]
export const CHARGING_ABORT_OPTIONS = [...CHARGING_ABORT_REASONS]
export const STOP_REASON_OPTIONS = [...PROTOCOL_STOP_REASONS]
</script>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Send } from '@lucide/vue'
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElInputNumber, ElMessageBox, ElOption, ElRadioButton, ElRadioGroup, ElSelect, ElTag } from 'element-plus'
import { OMIT_FRAME_TARGETS } from '../../../core/domain/scenario-fault'
import type { ScenarioFault, ScenarioScope, ScenarioTarget, TransportWriteRole } from '../../../core/domain/scenario-fault'
import type { ScenariosStore } from '../stores/scenarios'

const props = defineProps<{ store: ScenariosStore; target: ScenarioTarget }>()
const selected = ref<typeof FAULT_TYPES[number]>('START_FAILURE')
const scopeKind = ref<'CURRENT_GUN' | 'ALL_SAME_TYPE'>('CURRENT_GUN')
const draft = reactive({
  timing: 'IMMEDIATE' as 'IMMEDIATE' | 'NEXT_STAGE', reason: 'device-fault', durationMs: 1000, parts: 2, delayMs: 1000,
  omitFrameRole: 'RESPONSE' as TransportWriteRole, omitFrameMessageType: 0x33,
  value: '12345678901234567890123456789012', stopReason: 0x40, energyKwh: 0, amount: 0,
  buckets: {
    sharp: { energy: 0, amount: 0 }, peak: { energy: 0, amount: 0 }, flat: { energy: 0, amount: 0 }, valley: { energy: 0, amount: 0 },
  },
})
const allGroups = [
  { name: '业务 / 设备', types: ['START_FAILURE', 'CHARGING_ABORT', 'EMERGENCY_STOP'] },
  { name: 'BMS', types: ['BMS_TIMEOUT'] },
  { name: '传输', types: ['CRC_CORRUPTION', 'SPLIT_WRITE', 'MERGE_FRAME', 'OMIT_FRAME', 'PLATFORM_RESPONSE_DELAY'] },
  { name: '账单', types: ['BILL_DELAY', 'DUPLICATE_BILL', 'WRONG_TRANSACTION_ID', 'WRONG_STOP_REASON', 'ILLEGAL_PERIOD_TOTALS'] },
] as const
const groups = computed(() => allGroups.filter(({ name }) => name !== 'BMS' || props.target.pileType === 'DC'))
const frameRoles = [
  { value: 'ACTIVE', label: '桩主动发送' },
  { value: 'RESPONSE', label: '平台指令应答' },
] as const
const omitFrameTargets = computed(() => OMIT_FRAME_TARGETS.filter(({ role, pileTypes }) =>
  role === draft.omitFrameRole && (!pileTypes || pileTypes.some((pileType) => pileType === props.target.pileType))))
watch(() => [draft.omitFrameRole, props.target.pileType] as const, () => {
  if (!omitFrameTargets.value.some(({ messageType }) => messageType === draft.omitFrameMessageType))
    draft.omitFrameMessageType = omitFrameTargets.value[0]?.messageType ?? 0x33
}, { immediate: true })
const labels: Readonly<Record<typeof FAULT_TYPES[number], string>> = {
  START_FAILURE: '启动失败', CHARGING_ABORT: '充电异常中止', EMERGENCY_STOP: '急停', BMS_TIMEOUT: 'BMS 超时',
  CRC_CORRUPTION: 'CRC 错误', SPLIT_WRITE: '拆包发送', MERGE_FRAME: '多帧合包', OMIT_FRAME: '指定报文漏发',
  PLATFORM_RESPONSE_DELAY: '平台应答延迟',
  BILL_DELAY: '账单延迟', DUPLICATE_BILL: '重复账单', WRONG_TRANSACTION_ID: '错误流水号', WRONG_STOP_REASON: '错误停止原因', ILLEGAL_PERIOD_TOTALS: '非法分时合计',
}
const oneShot = new Set(['CRC_CORRUPTION', 'SPLIT_WRITE', 'MERGE_FRAME', 'OMIT_FRAME', 'BILL_DELAY', 'DUPLICATE_BILL', 'WRONG_TRANSACTION_ID', 'WRONG_STOP_REASON', 'ILLEGAL_PERIOD_TOTALS'])
const bmsReasons = new Set<string>(['bms-not-ready', 'bms-handshake-timeout', 'bms-identification-timeout', 'bms-parameters-timeout', 'bms-ready-timeout', 'bms-status-timeout', 'bms-demand-timeout', 'bms-information-timeout'])
const startReasons = computed(() => START_FAILURE_OPTIONS.filter((reason) => props.target.pileType === 'DC' || !bmsReasons.has(reason)))
const abortReasons = computed(() => CHARGING_ABORT_OPTIONS.filter((reason) => props.target.pileType === 'DC' || !bmsReasons.has(reason)))
const reasons = computed(() => selected.value === 'START_FAILURE' ? startReasons.value : abortReasons.value)
watch(reasons, (options) => {
  if (!options.some((reason) => reason === draft.reason)) draft.reason = 'device-fault'
})
const hasParameters = computed(() => !['EMERGENCY_STOP', 'CRC_CORRUPTION', 'MERGE_FRAME', 'DUPLICATE_BILL'].includes(selected.value))
const bucketNames = { sharp: '尖', peak: '峰', flat: '平', valley: '谷' } as const
const reasonLabels: Record<(typeof START_FAILURE_OPTIONS)[number], string> = {
  'device-fault': '设备故障', 'module-fault': '模块故障', temperature: '温度故障', 'electronic-lock': '电子锁故障',
  'emergency-stop': '急停', unplugged: '未插枪', offline: '离线', 'no-billing-model': '无计费模型',
  'already-charging': '已在充电', 'bms-not-ready': 'BMS 未就绪', 'battery-reversed': '电池反接',
  contactor: '接触器故障', insulation: '绝缘异常', 'bms-handshake-timeout': 'BMS 握手超时',
  'bms-identification-timeout': 'BMS 辨识超时', 'bms-parameters-timeout': 'BMS 参数超时',
  'bms-ready-timeout': 'BMS 就绪超时', 'bms-status-timeout': 'BMS 状态超时',
  'bms-demand-timeout': 'BMS 需求超时', 'bms-information-timeout': 'BMS 信息超时', other: '其他',
}
const scaled4 = (value: number) => String(Math.round(value * 10_000))
const frameTargetLabel = (target: (typeof OMIT_FRAME_TARGETS)[number]) =>
  `${target.label}（0x${target.messageType.toString(16).toUpperCase().padStart(2, '0')}）`

function buildFault(): ScenarioFault {
  switch (selected.value) {
    case 'START_FAILURE': return { type: 'START_FAILURE', timing: draft.timing, reason: draft.reason as Extract<ScenarioFault, { type: 'START_FAILURE' }>['reason'] }
    case 'CHARGING_ABORT': return { type: 'CHARGING_ABORT', reason: draft.reason as Extract<ScenarioFault, { type: 'CHARGING_ABORT' }>['reason'] }
    case 'EMERGENCY_STOP': return { type: 'EMERGENCY_STOP' }
    case 'BMS_TIMEOUT': return { type: 'BMS_TIMEOUT', durationMs: draft.durationMs }
    case 'CRC_CORRUPTION': return { type: 'CRC_CORRUPTION' }
    case 'SPLIT_WRITE': return { type: 'SPLIT_WRITE', parts: draft.parts }
    case 'MERGE_FRAME': return { type: 'MERGE_FRAME' }
    case 'OMIT_FRAME': return { type: 'OMIT_FRAME', role: draft.omitFrameRole, messageType: draft.omitFrameMessageType }
    case 'PLATFORM_RESPONSE_DELAY': return { type: 'PLATFORM_RESPONSE_DELAY', delayMs: draft.delayMs }
    case 'BILL_DELAY': return { type: 'BILL_DELAY', delayMs: draft.delayMs }
    case 'DUPLICATE_BILL': return { type: 'DUPLICATE_BILL' }
    case 'WRONG_TRANSACTION_ID': return { type: 'WRONG_TRANSACTION_ID', value: draft.value }
    case 'WRONG_STOP_REASON': return { type: 'WRONG_STOP_REASON', value: draft.stopReason as Extract<ScenarioFault, { type: 'WRONG_STOP_REASON' }>['value'] }
    case 'ILLEGAL_PERIOD_TOTALS': return {
      type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: draft.energyKwh, amount: draft.amount,
      buckets: Object.fromEntries(Object.entries(draft.buckets).map(([key, value]) => [key, { energyTenThousandths: scaled4(value.energy), amountTenThousandths: scaled4(value.amount) }])) as Extract<ScenarioFault, { type: 'ILLEGAL_PERIOD_TOTALS' }>['buckets'],
    }
  }
}
async function submit() {
  if (scopeKind.value === 'ALL_SAME_TYPE') {
    try { await ElMessageBox.confirm('将故障注入全部同类型充电枪，是否继续？', '批量故障确认', { type: 'warning' }) } catch { return }
  }
  const scope: ScenarioScope = { kind: scopeKind.value, target: props.target }
  await props.store.injectFault(scope, buildFault())
}
</script>

<template>
  <section class="fault-drawer">
    <div class="fault-scroll workspace-drawer-scroll">
      <section class="fault-card workspace-card">
        <h3 class="workspace-card__title">
          故障类型
        </h3>
        <div
          v-for="group in groups"
          :key="group.name"
          class="fault-group"
        >
          <h4>{{ group.name }}</h4>
          <div
            class="fault-options"
            role="group"
            :aria-label="group.name"
          >
            <button
              v-for="type in group.types"
              :key="type"
              type="button"
              :data-fault-type="type"
              :aria-pressed="selected === type"
              @click="selected = type"
            >
              {{ labels[type] }}<small v-if="oneShot.has(type)">一次性</small>
            </button>
          </div>
        </div>
      </section>
      <section class="fault-card workspace-card">
        <div class="fault-card-heading">
          <h3 class="workspace-card__title">
            故障参数
          </h3>
          <ElTag
            size="small"
            type="info"
            disable-transitions
          >
            {{ labels[selected] }}
          </ElTag>
        </div>
        <p
          v-if="!hasParameters"
          class="fault-hint"
        >
          此故障不需要填写参数。
        </p>
        <ElForm
          v-else
          class="fault-parameters"
          label-position="top"
          @submit.prevent
        >
          <ElFormItem
            v-if="selected === 'START_FAILURE'"
            label="触发时点"
          >
            <ElRadioGroup v-model="draft.timing">
              <ElRadioButton value="IMMEDIATE">
                立即
              </ElRadioButton><ElRadioButton value="NEXT_STAGE">
                下一阶段
              </ElRadioButton>
            </ElRadioGroup>
          </ElFormItem>
          <ElFormItem
            v-if="selected === 'START_FAILURE' || selected === 'CHARGING_ABORT'"
            label="原因"
          >
            <ElSelect v-model="draft.reason">
              <ElOption
                v-for="reason in reasons"
                :key="reason"
                :label="reasonLabels[reason]"
                :value="reason"
              />
            </ElSelect>
          </ElFormItem>
          <ElFormItem
            v-if="selected === 'BMS_TIMEOUT'"
            label="持续时间 (ms)"
          >
            <ElInputNumber
              v-model="draft.durationMs"
              :min="0"
              :max="300000"
              controls-position="right"
            />
          </ElFormItem>
          <ElFormItem
            v-if="selected === 'SPLIT_WRITE'"
            label="拆分份数"
          >
            <ElInputNumber
              v-model="draft.parts"
              :min="2"
              :max="64"
              controls-position="right"
            />
          </ElFormItem>
          <ElFormItem
            v-if="selected === 'OMIT_FRAME'"
            label="发送方向"
          >
            <ElSelect v-model="draft.omitFrameRole">
              <ElOption
                v-for="role in frameRoles"
                :key="role.value"
                :label="role.label"
                :value="role.value"
              />
            </ElSelect>
          </ElFormItem>
          <ElFormItem
            v-if="selected === 'OMIT_FRAME'"
            label="报文类型"
          >
            <ElSelect v-model="draft.omitFrameMessageType">
              <ElOption
                v-for="frame in omitFrameTargets"
                :key="`${frame.role}-${frame.messageType}`"
                :label="frameTargetLabel(frame)"
                :value="frame.messageType"
              />
            </ElSelect>
          </ElFormItem>
          <div
            v-if="selected === 'OMIT_FRAME'"
            class="fault-hint"
          >
            仅丢弃下一条匹配报文；平台可能因未收到应答而超时报警，本地桩状态与计量仍继续。
          </div>
          <ElFormItem
            v-if="selected === 'PLATFORM_RESPONSE_DELAY' || selected === 'BILL_DELAY'"
            label="延迟 (ms)"
          >
            <ElInputNumber
              v-model="draft.delayMs"
              :min="0"
              :max="selected === 'BILL_DELAY' ? 86400000 : 300000"
              controls-position="right"
            />
          </ElFormItem>
          <ElFormItem
            v-if="selected === 'WRONG_TRANSACTION_ID'"
            label="32 位数字流水号"
          >
            <ElInput
              v-model="draft.value"
              maxlength="32"
            />
          </ElFormItem>
          <ElFormItem
            v-if="selected === 'WRONG_STOP_REASON'"
            label="停止原因"
          >
            <ElSelect
              v-model="draft.stopReason"
              data-testid="stop-reason-select"
            >
              <ElOption
                v-for="reason in STOP_REASON_OPTIONS"
                :key="reason"
                :label="`0x${reason.toString(16).toUpperCase()}`"
                :value="reason"
              />
            </ElSelect>
          </ElFormItem>
          <template v-if="selected === 'ILLEGAL_PERIOD_TOTALS'">
            <ElFormItem label="总电量 (kWh)">
              <ElInputNumber
                v-model="draft.energyKwh"
                :min="0"
                :max="429496.7295"
                :precision="4"
              />
            </ElFormItem>
            <ElFormItem label="总金额 (元)">
              <ElInputNumber
                v-model="draft.amount"
                :min="0"
                :max="429496.7295"
                :precision="4"
              />
            </ElFormItem>
            <ElFormItem
              v-for="(bucketLabel, bucket) in bucketNames"
              :key="`${bucket}-energy`"
              :label="`${bucketLabel}电量 (kWh)`"
              data-period-bucket
            >
              <ElInputNumber
                v-model="draft.buckets[bucket].energy"
                :min="0"
                :max="429496.7295"
                :precision="4"
              />
            </ElFormItem>
            <ElFormItem
              v-for="(bucketLabel, bucket) in bucketNames"
              :key="`${bucket}-amount`"
              :label="`${bucketLabel}金额 (元)`"
              data-period-bucket
            >
              <ElInputNumber
                v-model="draft.buckets[bucket].amount"
                :min="0"
                :max="429496.7295"
                :precision="4"
              />
            </ElFormItem>
          </template>
        </ElForm>
      </section>
    </div>
    <footer class="workspace-drawer-footer">
      <ElAlert
        v-if="store.error || store.notice"
        class="drawer-feedback"
        :title="store.error || store.notice"
        :type="store.error ? 'error' : store.noticeType"
        show-icon
        :closable="false"
      />
      <div class="fault-scope">
        <span>作用范围</span>
        <ElRadioGroup
          v-model="scopeKind"
          aria-label="故障作用范围"
        >
          <ElRadioButton value="CURRENT_GUN">
            当前枪
          </ElRadioButton><ElRadioButton value="ALL_SAME_TYPE">
            全部同类型枪
          </ElRadioButton>
        </ElRadioGroup>
      </div>
      <ElButton
        type="primary"
        :loading="store.busy"
        @click="submit"
      >
        <Send
          :size="15"
          aria-hidden="true"
        />注入故障
      </ElButton>
    </footer>
  </section>
</template>

<style scoped>
.fault-drawer {
  container: fault-drawer / inline-size;
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
  flex-direction: column;
}
.fault-scroll { display: grid; align-content: start; gap: 12px; }
.fault-card { padding: 14px; }
.fault-card-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
.fault-group {
  display: grid;
  grid-template-columns: 86px minmax(0, 1fr);
  align-items: start;
  gap: 6px 10px;
  padding-top: 10px;
}
.fault-group + .fault-group { margin-top: 10px; border-top: 1px solid var(--border-quiet); }
.fault-group h4 { margin: 7px 0 0; color: var(--text-secondary); font-size: 13px; font-weight: 600; }
.fault-options { display: flex; flex-wrap: wrap; gap: 6px; }
.fault-options button {
  display: flex;
  min-height: 31px;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border: 1px solid var(--color-border);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--text-workspace);
  font-size: 13px;
  cursor: pointer;
}
.fault-options button:hover { border-color: var(--accent-outline); }
.fault-options button:focus-visible { outline: 2px solid var(--accent-workspace); outline-offset: 2px; }
.fault-options button[aria-pressed="true"] { border-color: var(--accent-workspace); background: var(--surface-selected); color: var(--accent-workspace); }
.fault-options small { color: var(--text-secondary); font-size: 11px; }
.fault-parameters { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; }
.fault-parameters :deep(.el-form-item) { min-width: 0; margin-bottom: 0; }
.fault-parameters :deep(.el-form-item__label) { height: auto; margin-bottom: 6px; color: var(--text-secondary); line-height: 1.4; }
.fault-parameters :deep(.el-input-number), .fault-parameters :deep(.el-select) { width: 100%; }
.fault-hint { grid-column: 1 / -1; margin: 0; color: var(--text-secondary); font-size: 12px; line-height: 1.5; }
.fault-scope { display: grid; gap: 6px; color: var(--text-secondary); font-size: 14px; }

@container fault-drawer (max-width: 440px) {
  .fault-group { grid-template-columns: minmax(0, 1fr); }
  .fault-group h4 { margin: 0; }
  .fault-parameters { grid-template-columns: minmax(0, 1fr); }
}
</style>
