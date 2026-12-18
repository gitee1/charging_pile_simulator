<script setup lang="ts">
import { computed, ref } from 'vue'
import { CarFront, CreditCard, Octagon, Pencil, PlugZap, Power, QrCode, RotateCcw, SlidersHorizontal, TriangleAlert, Unplug, Wrench } from '@lucide/vue'
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElTag, ElTooltip } from 'element-plus'
import CardStartDialog from './CardStartDialog.vue'
import GunMetrics from './GunMetrics.vue'
import VinStartDialog from './VinStartDialog.vue'
import { drawersStore, type DrawersStore } from '../stores/drawers'
import type { DeviceFault, GunOperation, GunSnapshot, GunsStore } from '../stores/guns'
import GunNameDialog from './GunNameDialog.vue'
import GunQrCodeDialog from './GunQrCodeDialog.vue'
import { getPilesStore, type PilesStore } from '../stores/piles'

const props = defineProps<{ pileCode: string; pileType: 'AC' | 'DC'; protocolFamily?: 'V16' | 'TWO_WHEEL'; activeGearPower?: readonly number[]; gun: GunSnapshot; store: GunsStore; piles?: PilesStore; drawers?: DrawersStore }>()
const drawer = props.drawers ?? drawersStore
const piles = props.piles ?? getPilesStore()
const cardOpen = ref(false)
const vinOpen = ref(false)
const qrCodeOpen = ref(false)
const gunNameOpen = ref(false)
const isTwoWheel = computed(() => props.protocolFamily === 'TWO_WHEEL')
const defaultGunTitle = computed(() => isTwoWheel.value ? `两轮端口 ${props.gun.gunCode}` : `${props.pileType === 'AC' ? '交流' : '直流'} ${props.gun.gunCode} 枪`)
const target = computed(() => `${props.pileCode}:${props.gun.gunCode}`)
const startLabel = () => props.gun.startSource ? ({ local: '本地启动', remote: '平台远程启动', card: '在线刷卡', vin: 'VIN 启动' }[props.gun.startSource]) : '未启动'
const phaseLabel = () => ({ idle: '空闲', authorizing: '鉴权中', starting: '启动中', charging: '充电中', 'settlement-pending': '结算中', 'output-fault': '输出故障', 'lock-fault': '电子锁故障', 'no-port': '无端口' }[props.gun.phase] ?? props.gun.phase)
const orderLabel = () => props.gun.orderStatus ? ({ active: '进行中', pending: '待确认', confirmed: '已确认', illegal: '平台判非法', exhausted: '重试耗尽' }[props.gun.orderStatus] ?? props.gun.orderStatus) : '暂无订单'
const disabledReason = (action: string) => props.store.disabledReason(props.gun, action)
const run = (action: GunOperation) => props.store.runGunAction(action, props.pileCode, props.gun.gunCode)
const canSetGear = computed(() => isTwoWheel.value && props.gun.phase === 'charging' && Boolean(props.activeGearPower?.length) && !props.store.busy)
const setGear = (gear: number) => {
  if (canSetGear.value && gear !== props.gun.gear) return props.store.setTwoWheelGear(props.pileCode, props.gun.gunCode, gear)
}
const injectFault = (fault: DeviceFault) => props.store.injectDeviceFault(props.pileCode, props.gun.gunCode, fault)
</script>

<template>
  <article
    class="gun-panel"
    :data-phase="gun.phase"
    :data-emergency-stopped="gun.emergencyStopped"
  >
    <header class="gun-header">
      <div class="gun-identity">
        <div class="gun-title">
          <strong :title="gun.displayName || defaultGunTitle">{{ gun.displayName || defaultGunTitle }}</strong>
          <span
            v-if="gun.displayName"
            class="gun-code"
          >{{ defaultGunTitle }}</span>
          <ElButton
            class="gun-name-button"
            link
            circle
            aria-label="设置枪名称"
            title="设置枪名称"
            @click="gunNameOpen = true"
          >
            <Pencil :size="14" />
          </ElButton>
        </div>
        <div class="state-tags">
          <span class="phase-badge">{{ phaseLabel() }}</span>
          <ElTag
            v-if="!isTwoWheel"
            size="small"
            :type="gun.atHome ? 'info' : 'primary'"
          >
            {{ gun.atHome ? '已归位' : '已取枪' }}
          </ElTag>
          <ElTag
            v-if="!isTwoWheel"
            size="small"
            :type="gun.pluggedIn ? 'success' : 'info'"
          >
            {{ gun.pluggedIn ? '已插车' : '未插车' }}
          </ElTag>
          <ElTag
            v-if="gun.emergencyStopped"
            size="small"
            type="danger"
          >
            急停中
          </ElTag>
        </div>
      </div>
      <ElButton
        class="qr-code-button"
        :aria-label="gun.platformQrCode ? '查看平台二维码' : gun.qrCodeLink ? '设置本地二维码' : '设置二维码'"
        :type="gun.platformQrCode || gun.qrCodeLink ? 'primary' : 'default'"
        plain
        @click="qrCodeOpen = true"
      >
        <QrCode :size="14" />{{ gun.platformQrCode ? '平台二维码' : gun.qrCodeLink ? '本地二维码' : '设置二维码' }}
      </ElButton>
    </header>
    <div class="transaction-line">
      <span>启动方式：<strong>{{ startLabel() }}</strong></span>
      <span>订单：<strong>{{ orderLabel() }}</strong></span>
      <span
        data-testid="transaction-id"
        class="transaction-id"
        :title="gun.transactionId"
      >{{ gun.transactionId || '暂无流水号' }}</span>
    </div>
    <GunMetrics
      :gun="gun"
      :pile-type="pileType"
      :protocol-family="protocolFamily"
    />
    <div
      v-if="isTwoWheel"
      class="action-strip"
    >
      <div class="action-group start-actions" role="group" aria-label="启动与档位">
        <ElButton
          aria-label="本地启动"
          :disabled="Boolean(disabledReason('localStart'))"
          @click="run('localStart')"
        >
          <Power :size="15" />本地启动
        </ElButton>
        <ElDropdown
          trigger="click"
          :disabled="!canSetGear"
          @command="setGear($event as number)"
        >
          <ElButton
            aria-label="切换功率档位"
            :disabled="!canSetGear"
            :title="gun.phase === 'charging' ? '切换功率档位' : '仅充电中可切换功率档位'"
          >
            <SlidersHorizontal :size="15" aria-hidden="true" />切换档位
          </ElButton>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem
                v-for="(power, index) in activeGearPower"
                :key="index"
                :command="index + 1"
                :disabled="gun.gear === index + 1"
              >
                {{ index + 1 }} 档 · {{ power / 10 }} W{{ gun.gear === index + 1 ? '（当前）' : '' }}
              </ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <ElButton
          aria-label="在线刷卡启动"
          :title="disabledReason('startByCard')"
          :disabled="Boolean(disabledReason('startByCard'))"
          @click="cardOpen = true"
        >
          <CreditCard :size="15" />刷卡启动
        </ElButton>
      </div>
      <div class="action-group safety-actions" role="group" aria-label="停充与故障">
        <ElButton
          aria-label="本地停止"
          :disabled="Boolean(disabledReason('localStop'))"
          @click="run('localStop')"
        >
          本地停止
        </ElButton>
        <ElButton
          type="danger"
          plain
          aria-label="急停"
          :disabled="Boolean(disabledReason('emergencyStop'))"
          @click="run('emergencyStop')"
        >
          <Octagon :size="15" />急停
        </ElButton>
        <ElButton
          aria-label="复位"
          :disabled="Boolean(disabledReason('reset'))"
          @click="run('reset')"
        >
          <RotateCcw :size="15" />复位
        </ElButton>
        <ElDropdown
          trigger="click"
          @command="injectFault($event as DeviceFault)"
        >
          <ElButton aria-label="设备故障">
            <TriangleAlert :size="15" />设备故障
          </ElButton><template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem command="device">
                设备故障
              </ElDropdownItem><ElDropdownItem command="module">
                模块故障
              </ElDropdownItem><ElDropdownItem command="temperature">
                温度故障
              </ElDropdownItem><ElDropdownItem command="lock">
                电子锁故障
              </ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <ElButton
          aria-label="清除设备故障"
          :disabled="Boolean(disabledReason('clearFault'))"
          @click="run('clearFault')"
        >
          <Wrench :size="15" />清障
        </ElButton>
      </div>
    </div>
    <div
      v-else
      class="action-strip"
    >
      <div class="action-group vehicle-actions" role="group" aria-label="车辆与启动">
        <ElTooltip :content="disabledReason('take') || '模拟现场取枪'">
          <span><ElButton
            aria-label="取枪"
            :title="disabledReason('take')"
            :disabled="Boolean(disabledReason('take'))"
            @click="run('take')"
          >取枪</ElButton></span>
        </ElTooltip>
        <ElTooltip :content="disabledReason('return') || '模拟枪头归位'">
          <span><ElButton
            aria-label="归位"
            :disabled="Boolean(disabledReason('return'))"
            @click="run('return')"
          ><RotateCcw :size="15" />归位</ElButton></span>
        </ElTooltip>
        <ElTooltip :content="disabledReason('plug') || '模拟车辆插枪'">
          <span><ElButton
            aria-label="插车"
            :disabled="Boolean(disabledReason('plug'))"
            @click="run('plug')"
          ><PlugZap :size="15" />插车</ElButton></span>
        </ElTooltip>
        <ElTooltip :content="disabledReason('unplug') || '模拟车辆拔枪'">
          <span><ElButton
            aria-label="拔车"
            :disabled="Boolean(disabledReason('unplug'))"
            @click="run('unplug')"
          ><Unplug :size="15" />拔车</ElButton></span>
        </ElTooltip>
        <ElButton
          aria-label="在线刷卡启动"
          :title="disabledReason('startByCard')"
          :disabled="Boolean(disabledReason('startByCard'))"
          @click="cardOpen = true"
        >
          <CreditCard :size="15" />刷卡
        </ElButton>
        <ElButton
          aria-label="VIN 启动"
          :title="disabledReason('startByVin')"
          :disabled="Boolean(disabledReason('startByVin'))"
          @click="vinOpen = true"
        >
          <CarFront :size="15" />VIN
        </ElButton>
      </div>
      <div class="action-group safety-actions" role="group" aria-label="停充与故障">
        <ElButton
          aria-label="本地停止"
          :disabled="Boolean(disabledReason('localStop'))"
          @click="run('localStop')"
        >
          本地停止
        </ElButton>
        <ElButton
          type="danger"
          plain
          aria-label="急停"
          :disabled="Boolean(disabledReason('emergencyStop'))"
          @click="run('emergencyStop')"
        >
          <Octagon :size="15" />急停
        </ElButton>
        <ElButton
          aria-label="复位"
          :disabled="Boolean(disabledReason('reset'))"
          @click="run('reset')"
        >
          <RotateCcw :size="15" />复位
        </ElButton>
        <ElDropdown
          trigger="click"
          @command="injectFault($event as DeviceFault)"
        >
          <ElButton aria-label="设备故障">
            <TriangleAlert :size="15" />设备故障
          </ElButton><template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem command="device">
                设备故障
              </ElDropdownItem><ElDropdownItem command="module">
                模块故障
              </ElDropdownItem><ElDropdownItem command="temperature">
                温度故障
              </ElDropdownItem><ElDropdownItem command="lock">
                电子锁故障
              </ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <ElButton
          aria-label="清除设备故障"
          :disabled="Boolean(disabledReason('clearFault'))"
          @click="run('clearFault')"
        >
          <Wrench :size="15" />清除
        </ElButton>
      </div>
      <div class="action-group debug-actions" role="group" aria-label="调试工具">
        <ElButton
          aria-label="打开场景控制"
          title="打开场景控制"
          @click="drawer.openScenario(target)"
        >
          <SlidersHorizontal :size="15" />场景控制
        </ElButton>
        <ElButton
          aria-label="打开故障注入"
          title="打开故障注入"
          @click="drawer.openFault(target)"
        >
          <TriangleAlert :size="15" />故障注入
        </ElButton>
      </div>
    </div>
    <footer>
      <span :title="isTwoWheel ? '桩最近一次成功回复平台端口状态查询的时间' : undefined">
        {{ isTwoWheel ? '最近响应' : '最近上报' }}：{{ gun.reportedAt || '--' }}
      </span>
    </footer>
    <CardStartDialog
      v-model="cardOpen"
      :pile-code="pileCode"
      :gun-code="gun.gunCode"
      :protocol-family="protocolFamily"
      :store="store"
    />
    <GunQrCodeDialog
      v-model="qrCodeOpen"
      :pile-code="pileCode"
      :gun-code="gun.gunCode"
      :qr-code-link="gun.qrCodeLink"
      :platform-qr-code="gun.platformQrCode"
      :piles="piles"
    />
    <GunNameDialog
      v-model="gunNameOpen"
      :pile-code="pileCode"
      :gun-code="gun.gunCode"
      :gun-display-name="gun.displayName"
      :piles="piles"
    />
    <VinStartDialog
      v-if="!isTwoWheel"
      v-model="vinOpen"
      :pile-code="pileCode"
      :gun-code="gun.gunCode"
      :store="store"
    />
  </article>
</template>

<style scoped>
.gun-panel {
  --phase-ink: var(--text-secondary);
  --phase-surface: var(--surface-muted);
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--color-border);
  border-top: 3px solid #cbd7e3;
  border-radius: 10px;
  background: var(--color-surface);
  container-type: inline-size;
}
.gun-panel[data-phase="charging"] {
  --phase-ink: var(--text-success);
  --phase-surface: var(--surface-success);
  --power-ink: var(--text-success);
  --power-surface: var(--surface-success);
  border-top-color: #399772;
}
.gun-panel:is([data-phase="starting"], [data-phase="authorizing"], [data-phase="waiting-for-auth"], [data-phase="waiting-for-plug"], [data-phase="settlement-pending"]) {
  --phase-ink: var(--text-warning);
  --phase-surface: var(--surface-warning);
  border-top-color: #c59138;
}
.gun-panel:is([data-phase*="fault"], [data-emergency-stopped="true"]) {
  --phase-ink: var(--text-danger);
  --phase-surface: var(--surface-danger);
  border-top-color: #c55363;
}
.gun-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 10px;
}
.gun-identity { display: grid; min-width: 0; gap: 6px; }
.gun-title, .state-tags { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 5px; }
.gun-title strong {
  max-width: 100%;
  overflow: hidden;
  color: var(--text-workspace);
  font-size: 16px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gun-code { color: var(--text-secondary); font-size: 11px; }
.gun-title .gun-name-button { width: 26px; height: 26px; margin: 0; color: var(--text-secondary); }
.gun-title .gun-name-button:hover { color: var(--accent-workspace); background: var(--surface-selected); }
.phase-badge {
  display: inline-flex;
  min-height: 22px;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--phase-surface);
  color: var(--phase-ink);
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}
.phase-badge::before { width: 6px; height: 6px; border-radius: 50%; background: currentColor; content: ''; }
.state-tags :deep(.el-tag) { height: 22px; border-radius: 5px; }
.state-tags :deep(.el-tag--info) { --el-tag-text-color: var(--text-secondary); }
.state-tags :deep(.el-tag--primary) { --el-tag-text-color: var(--accent-workspace); }
.state-tags :deep(.el-tag--success) { --el-tag-text-color: var(--text-success); }
.state-tags :deep(.el-tag--danger) { --el-tag-text-color: var(--text-danger); }
.qr-code-button { min-height: 31px; margin: 0; padding-inline: 9px; border-radius: 6px; font-size: 12px; }
.qr-code-button :deep(svg) { margin-right: 4px; }
.transaction-line {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 5px 12px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--surface-muted);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.45;
}
.transaction-line strong { color: var(--text-workspace); font-weight: 600; }
.transaction-id {
  grid-column: 1 / -1;
  min-width: 0;
  overflow: hidden;
  font-family: Consolas, "Microsoft YaHei", monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.action-strip { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.action-group {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: center;
  gap: 6px;
}
.action-group > * { min-width: 0; }
.action-group :deep(.el-button) {
  width: 100%;
  min-height: 32px;
  margin: 0;
  padding-inline: 5px;
  border-radius: 6px;
  font-size: 12px;
}
.action-group :deep(.el-button > span) { gap: 4px; }
.action-group :deep(svg) { flex: none; }
.action-group :deep(.el-button--danger.is-plain:not(.is-disabled)) {
  --el-button-bg-color: var(--surface-danger);
  --el-button-text-color: var(--text-danger);
  --el-button-border-color: #edbbc5;
}
.debug-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border-quiet);
}
.debug-actions :deep(.el-button) {
  width: auto;
  margin: 0;
  padding-inline: 8px;
  border-color: transparent;
  background: var(--surface-muted);
  color: var(--text-secondary);
}
.debug-actions :deep(.el-button:hover) { background: var(--surface-selected); color: var(--accent-workspace); }
footer {
  margin-top: auto;
  color: var(--text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
@container (min-width: 360px) {
  .vehicle-actions { grid-template-columns: repeat(6, minmax(0, 1fr)); }
}
@container (min-width: 400px) {
  .safety-actions { grid-template-columns: repeat(5, minmax(0, 1fr)); }
}
</style>
