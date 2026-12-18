import { createRouter, createWebHashHistory } from 'vue-router'
import WorkbenchView from './views/WorkbenchView.vue'
import PileConfigView from './views/PileConfigView.vue'
import ScenarioView from './views/ScenarioView.vue'
import BillingModelView from './views/BillingModelView.vue'
import PlatformSettingsView from './views/PlatformSettingsView.vue'
import OrdersView from './views/OrdersView.vue'
import ProtocolLogView from './views/ProtocolLogView.vue'
import HelpView from './views/HelpView.vue'

export const router = createRouter({ history: createWebHashHistory(), routes: [
  { path: '/', redirect: '/workbench' }, { path: '/workbench', component: WorkbenchView, meta: { label: '工作台' } },
  { path: '/piles', component: PileConfigView, props: (route) => ({ create: route.query.mode === 'create' }), meta: { label: '桩配置' } }, { path: '/scenarios', component: ScenarioView, meta: { label: '场景编排' } },
  { path: '/billing', component: BillingModelView, meta: { label: '计费模型' } }, { path: '/platform', component: PlatformSettingsView, meta: { label: '平台设置' } },
  { path: '/orders', component: OrdersView, meta: { label: '订单中心' } }, { path: '/protocol', component: ProtocolLogView, meta: { label: '协议日志' } },
  { path: '/help', component: HelpView, meta: { label: '使用帮助', hideInspector: true } },
] })
export default router
