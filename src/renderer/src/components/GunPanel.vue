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

const props = defineProps<{ pileCode: string; pileType: 'AC' | 'DC'; protocolFamily?: 'V16' | 'TWO_WHEEL'; gun: GunSnapshot; store: GunsStore; piles?: PilesStore; drawers?: DrawersStore }>()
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
const injectFault = (fault: DeviceFault) => props.store.injectDeviceFault(props.pileCode, props.gun.gunCode, fault)
</script>

<template>
  <article class="gun-panel">
    <header>
      <div class="gun-title">
        <strong>{{ gun.displayName || defaultGunTitle }}</strong>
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
        <span>{{ phaseLabel() }}</span>
      </div>
      <div class="state-tags">
        <ElButton
          class="qr-code-button"
          aria-label="设置二维码"
          :type="gun.qrCodeLink ? 'primary' : 'default'"
          plain
          @click="qrCodeOpen = true"
        >
          <QrCode :size="14" />{{ gun.qrCodeLink ? '二维码' : '设置二维码' }}
        </ElButton>
        <ElTag
          v-if="isTwoWheel"
          size="small"
          :type="gun.phase === 'charging' ? 'success' : gun.phase.includes('fault') ? 'danger' : 'info'"
        >
          {{ phaseLabel() }}
        </ElTag>
        <ElTag
          v-else
          size="small"
          :type="gun.atHome ? 'info' : 'primary'"
        >
          {{ gun.atHome ? '已归位' : '已取枪' }}
        </ElTag><ElTag
          v-if="!isTwoWheel"
          size="small"
          :type="gun.pluggedIn ? 'success' : 'info'"
        >
          {{ gun.pluggedIn ? '已插车' : '未插车' }}
        </ElTag><ElTag
          v-if="gun.emergencyStopped"
          size="small"
          type="danger"
        >
          急停中
        </ElTag>
      </div>
    </header>
    <div class="transaction-line">
      <span>启动方式：{{ startLabel() }}</span>
      <span>订单：{{ orderLabel() }}</span><span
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
      <ElButton
        aria-label="本地启动"
        :disabled="Boolean(disabledReason('localStart'))"
        @click="run('localStart')"
      >
        <Power :size="15" />本地启动
      </ElButton>
      <ElButton
        aria-label="在线刷卡启动"
        :title="disabledReason('startByCard')"
        :disabled="Boolean(disabledReason('startByCard'))"
        @click="cardOpen = true"
      >
        <CreditCard :size="15" />刷卡启动
      </ElButton>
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
    <div
      v-else
      class="action-strip"
    >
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
      <ElButton
        circle
        aria-label="打开场景控制"
        title="打开场景控制"
        @click="drawer.openScenario(target)"
      >
        <SlidersHorizontal :size="16" />
      </ElButton>
      <ElButton
        circle
        aria-label="打开故障注入"
        title="打开故障注入"
        @click="drawer.openFault(target)"
      >
        <TriangleAlert :size="16" />
      </ElButton>
    </div>
    <footer><span>最近上报：{{ gun.reportedAt || '--' }}</span></footer>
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
.gun-panel{display:flex;min-width:0;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--color-border);border-radius:8px;background:var(--color-surface)}header,.state-tags,.transaction-line,.action-strip{display:flex;align-items:center}header{justify-content:space-between;gap:12px}header>div:first-child{display:flex;min-width:0;align-items:baseline;gap:8px}header strong{font-size:15px}header span,.transaction-line,footer{color:var(--color-muted);font-size:11px}.state-tags{flex:none;gap:5px}.qr-code-button{margin:0!important}.qr-code-button :deep(svg){margin-right:4px}.transaction-line{justify-content:space-between;gap:12px}.transaction-id{min-width:0;overflow:hidden;font-family:ui-monospace,monospace;text-overflow:ellipsis;white-space:nowrap}.action-strip{flex-wrap:wrap;gap:6px}.action-strip :deep(.el-button){margin:0}.action-strip :deep(svg){margin-right:4px}footer{text-align:right}
</style>
