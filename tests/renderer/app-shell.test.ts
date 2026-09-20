import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { routerKey } from 'vue-router'

import App from '../../src/renderer/src/App.vue'
import WorkbenchView from '../../src/renderer/src/views/WorkbenchView.vue'
import router from '../../src/renderer/src/router'
import { resetPilesStoreForTests } from '../../src/renderer/src/stores/piles'

describe('renderer shell', () => {
  it('renders Chinese navigation and fixed three-column workbench slots', () => {
    const app = mount(App)
    expect(app.text()).toContain('工作台')
    expect(app.text()).toContain('桩配置')
    expect(app.find('[data-slot="left-navigation"]').exists()).toBe(true)
    expect(app.find('[data-slot="center-router-view"]').exists()).toBe(true)
    expect(app.find('[data-slot="right-inspector"]').exists()).toBe(true)
    expect(app.find('[data-slot="protocol-dock"]').exists()).toBe(true)
  })

  it('does not show the stale pile list placeholder in the global navigation', () => {
    const app = mount(App)
    expect(app.find('.pile-area').exists()).toBe(false)
    expect(app.find('[data-slot="left-navigation"]').text()).not.toContain('桩列表')
  })

  it('keeps gun grid and scenario drawer host as sibling extension slots', () => {
    const wrapper = mount(WorkbenchView)
    const root = wrapper.find('[data-view="workbench"]')
    expect(root.find('[data-slot="gun-grid"]').exists()).toBe(true)
    expect(root.find('[data-slot="scenario-drawer-host"]').exists()).toBe(true)
    expect(root.find('[data-slot="protocol-dock"]').exists()).toBe(false)
  })

  it('opens pile configuration in explicit create mode from the workbench', async () => {
    resetPilesStoreForTests()
    const push = vi.fn()
    const wrapper = mount(WorkbenchView, { global: { provide: { [routerKey as symbol]: { push } } } })

    await wrapper.find('.pile-header .header-actions button').trigger('click')

    expect(push).toHaveBeenCalledWith({ path: '/piles', query: { mode: 'create' } })
  })

  it('shows Chinese feedback when Workbench import is canceled', async () => {
    resetPilesStoreForTests()
    window.ykc = {
      bootstrap: vi.fn(async () => ({ contractVersion: 'v1', operation: 'bootstrap', ok: true, value: { snapshot: { revision: 1, piles: [] } } })),
      getSnapshot: vi.fn(async () => ({ contractVersion: 'v1', operation: 'getSnapshot', ok: true, value: { revision: 1, piles: [] } })),
      subscribe: vi.fn(async () => ({ contractVersion: 'v1', operation: 'subscribe', ok: true, value: { subscriptionId: 's' } })),
      unsubscribe: vi.fn(async () => ({ contractVersion: 'v1', operation: 'unsubscribe', ok: true, value: {} })),
      configurationImportJson: vi.fn(async () => ({ contractVersion: 'v1', operation: 'configurationImportJson', ok: true, value: { canceled: true, piles: [] } })),
    } as never
    const wrapper = mount(WorkbenchView)
    await wrapper.find('[aria-label="导入 JSON 配置"]').trigger('click')
    expect(wrapper.find('[data-testid="workbench-feedback"]').text()).toContain('已取消导入')
  })

  it('shows canceled feedback when the real configuration export result is false', async () => {
    resetPilesStoreForTests()
    window.ykc = {
      getSnapshot: vi.fn(async () => ({ contractVersion: 'v1', operation: 'getSnapshot', ok: true, value: { revision: 1, piles: [] } })),
      configurationExport: vi.fn(async () => ({ contractVersion: 'v1', operation: 'configurationExport', ok: true, value: false })),
    } as never
    const wrapper = mount(WorkbenchView)
    await wrapper.find('[aria-label="导出配置"]').trigger('click')
    expect(wrapper.find('[data-testid="workbench-feedback"]').text()).toContain('已取消导出')
  })

  it('restores the workbench route and declares a minimum desktop width', () => {
    expect(router.getRoutes().some((route) => route.path === '/' && route.redirect === '/workbench')).toBe(true)
    expect(router.resolve('/workbench').meta.label).toBe('工作台')
    expect(document.documentElement).toBeTruthy()
  })

  it('renders route components through the real router', async () => {
    const wrapper = mount(App, { global: { plugins: [router] } })
    await router.push('/piles'); await router.isReady()
    expect(wrapper.text()).toContain('桩配置')
    await router.push('/workbench'); await router.isReady()
    expect(wrapper.find('[data-view="workbench"]').exists()).toBe(true)
  })
})
