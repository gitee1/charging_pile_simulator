import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import App from '../../src/renderer/src/App.vue'
import router from '../../src/renderer/src/router'

async function mountApp(path: string) {
  const testRouter = createRouter({ history: createMemoryHistory(), routes: router.options.routes })
  await testRouter.push(path)
  const app = mount(App, { attachTo: document.body, global: { plugins: [testRouter] } })
  return { app, testRouter }
}

enableAutoUnmount(afterEach)

describe('usage help', () => {
  it('opens the grouped manual from the primary navigation and links to the pile create form', async () => {
    const { app, testRouter } = await mountApp('/workbench')
    const navLink = app.get('[data-slot="left-navigation"] a[href="/help"]')
    expect(navLink.text()).toBe('使用帮助')
    await navLink.trigger('click')
    await flushPromises()

    const manual = app.get('[data-view="help"]')
    expect(app.get('[data-slot="right-inspector"]').isVisible()).toBe(false)
    expect(app.get('[data-slot="protocol-dock"]').isVisible()).toBe(true)
    expect(manual.findAll('nav h3').map((heading) => heading.text())).toEqual([
      '入门与接入', '充电操作', '场景与故障', '记录与排查',
    ])
    expect(manual.get('article h2').text()).toBe('创建充电桩')
    expect(manual.get('article ol').text()).toContain('保存配置')

    await manual.get('article footer a').trigger('click')
    await flushPromises()
    expect(testRouter.currentRoute.value.fullPath).toBe('/piles?mode=create')
    expect(app.get('[data-slot="right-inspector"]').isVisible()).toBe(true)
    expect(app.get('[data-view="pile-config"] h2#pile-editor-title').text()).toBe('新建充电桩')
  })

  it('deep-links to a topic, then switches articles with exactly one active link', async () => {
    const { app, testRouter } = await mountApp('/help?topic=vin-charging')
    const manual = app.get('[data-view="help"]')
    expect(manual.get('article h2').text()).toBe('VIN 启动充电')
    expect(manual.get('article ol').text()).toContain('发送鉴权')

    await manual.get('nav a[href="/help?topic=simulate-fault"]').trigger('click')
    await flushPromises()
    expect(testRouter.currentRoute.value.query.topic).toBe('simulate-fault')
    expect(manual.get('article h2').text()).toBe('模拟故障与恢复')
    expect(manual.get('article ol').text()).toContain('清障')
    expect(manual.findAll('nav a[aria-current="page"]').map((link) => link.text())).toEqual(['模拟故障与恢复'])
  })

  it('filters handbook topics and recovers from an empty search', async () => {
    const { app } = await mountApp('/help')
    const manual = app.get('[data-view="help"]')
    const search = manual.get('input[type="search"]')
    await search.setValue('ＶＩＮ　车架号')
    expect(manual.findAll('nav a').map((link) => link.text())).toEqual(['VIN 启动充电'])
    expect(manual.get('article h2').text()).toBe('VIN 启动充电')

    await search.setValue('不存在的帮助主题')
    expect(manual.get('[role="status"]').text()).toBe('0 篇')
    expect(manual.get('#help-empty-title').text()).toBe('没有找到相关手册')
    await manual.get('button').trigger('click')
    expect(manual.findAll('nav a')).toHaveLength(9)
    expect(manual.get('article h2').text()).toBe('创建充电桩')
  })
})
