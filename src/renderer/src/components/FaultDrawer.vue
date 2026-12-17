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
import { ElAlert, ElButton, ElFormItem, ElInput, ElInputNumber, ElMessageBox, ElOption, ElRadioButton, ElRadioGroup, ElSelect } from 'element-plus'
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
const groups = computed(() => allGroups.map((group) => ({ ...group, types: group.types.filter((type) => props.target.pileType === 'DC' || type !== 'BMS_TIMEOUT') })))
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
const bucketNames = { sharp: '尖', peak: '峰', flat: '平', valley: '谷' } as const
const reasonLabel = (reason: string) => ({ 'device-fault': '设备故障', 'module-fault': '模块故障', temperature: '温度故障', 'electronic-lock': '电子锁故障', 'emergency-stop': '急停', unplugged: '未插枪', offline: '离线', 'no-billing-model': '无计费模型', 'already-charging': '已在充电', 'bms-not-ready': 'BMS 未就绪', other: '其他' }[reason] ?? reason)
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
    <ElAlert
      v-if="store.error"
      :title="store.error"
      type="error"
      show-icon
      :closable="false"
    />
    <ElAlert
      v-else-if="store.notice"
      :title="store.notice"
      :type="store.noticeType"
      show-icon
      :closable="false"
    />
    <div class="fault-groups">
      <section
        v-for="group in groups"
        :key="group.name"
      >
        <h3>{{ group.name }}</h3>
        <div class="fault-options">
          <button
            v-for="type in group.types"
            :key="type"
            type="button"
            :data-fault-type="type"
            :class="{ selected: selected === type }"
            @click="selected = type"
          >
            {{ labels[type] }}<small v-if="oneShot.has(type)">一次性</small>
          </button>
        </div>
      </section>
    </div>
    <div class="fault-parameters">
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
            v-for="reason in selected === 'START_FAILURE' ? startReasons : abortReasons"
            :key="reason"
            :label="reasonLabel(reason)"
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
    </div>
    <footer>
      <ElRadioGroup v-model="scopeKind">
        <ElRadioButton value="CURRENT_GUN">
          当前枪
        </ElRadioButton><ElRadioButton value="ALL_SAME_TYPE">
          全部同类型枪
        </ElRadioButton>
      </ElRadioGroup><ElButton
        type="primary"
        :loading="store.busy"
        @click="submit"
      >
        <Send :size="15" />注入故障
      </ElButton>
    </footer>
  </section>
</template>

<style scoped>
.fault-drawer{display:flex;min-width:0;flex-direction:column;gap:12px}.fault-groups{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.fault-groups section{min-width:0}.fault-groups h3{margin:0 0 6px;color:var(--color-muted);font-size:12px}.fault-options{display:flex;flex-wrap:wrap;gap:5px}.fault-options button{display:flex;align-items:center;gap:4px;padding:6px 8px;border:1px solid var(--color-border);border-radius:5px;background:var(--color-surface);font-size:11px}.fault-options button.selected{border-color:#5c8fd8;background:#eef5ff;color:#24568f}.fault-options small{color:var(--color-muted);font-size:9px}.fault-parameters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 10px}.fault-parameters :deep(.el-input-number),.fault-parameters :deep(.el-select){width:100%}.fault-hint{grid-column:1/-1;margin:-6px 0 8px;color:var(--color-muted);font-size:11px}footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:10px;border-top:1px solid var(--color-border)}footer :deep(svg){margin-right:4px}
</style>
