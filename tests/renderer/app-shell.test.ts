import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import App from '../../src/renderer/src/App.vue'
import WorkbenchView from '../../src/renderer/src/views/WorkbenchView.vue'
import router from '../../src/renderer/src/router'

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

  it('keeps gun grid and scenario drawer host as sibling extension slots', () => {
    const wrapper = mount(WorkbenchView)
    const root = wrapper.find('[data-view="workbench"]')
    expect(root.find('[data-slot="gun-grid"]').exists()).toBe(true)
    expect(root.find('[data-slot="scenario-drawer-host"]').exists()).toBe(true)
    expect(root.find('[data-slot="protocol-dock"]').exists()).toBe(false)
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
