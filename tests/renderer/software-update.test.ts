import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import SoftwareUpdate from '../../src/renderer/src/components/SoftwareUpdate.vue'
import type { DesktopUpdateApi, DesktopUpdateState } from '../../src/shared/desktop-update'

const base = { currentVersion: '1.1.0', target: 'windows-x64-setup' as const }
const release = { tag: 'v1.2.0', version: '1.2.0', hasPackage: true, canDownload: true }

function mountUpdate(initial: DesktopUpdateState) {
  let report: (state: DesktopUpdateState) => void = () => { throw new Error('Update listener was not installed') }
  const unsubscribe = vi.fn()
  const api = {
    getState: vi.fn(async () => initial), check: vi.fn(), download: vi.fn(), install: vi.fn(), openRelease: vi.fn(),
    onState: vi.fn((listener) => { report = listener; return unsubscribe }),
  } satisfies DesktopUpdateApi
  window.desktopUpdates = api
  const wrapper = mount(SoftwareUpdate, {
    global: { stubs: { ElDialog: defineComponent({
      props: { modelValue: Boolean },
      template: '<div v-if="modelValue" role="dialog"><slot/><slot name="footer"/></div>',
    }) } },
  })
  const click = (label: string) => {
    const button = wrapper.findAll('button').find((item) => item.text() === label)
    if (!button) throw new Error(`No such button: ${label}`)
    return button.trigger('click')
  }
  return { wrapper, api, click, unsubscribe, report: (state: DesktopUpdateState) => { report(state) } }
}

afterEach(() => { delete window.desktopUpdates })

describe('software update panel', () => {
  it('shows the current version and allows checking, downloading and installing independently', async () => {
    const { wrapper, click, api, report, unsubscribe } = mountUpdate({ ...base, status: 'idle', revision: 0 })
    await wrapper.get('button.update-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('充电桩模拟器')
    expect(wrapper.text()).toContain('当前版本 v1.1.0')
    await click('检查更新')
    expect(api.check).toHaveBeenCalledTimes(1)
    report({ ...base, status: 'available', release, revision: 2 })
    await flushPromises()
    expect(wrapper.text()).toContain('发现新版本 v1.2.0')
    await click('下载更新')
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(api.install).not.toHaveBeenCalled()
    report({ ...base, status: 'downloading', release, percent: 36, revision: 3 })
    await flushPromises()
    expect(wrapper.get('progress').attributes('value')).toBe('36')
    report({ ...base, status: 'ready', release, revision: 5 })
    report({ ...base, status: 'downloading', release, percent: 76, revision: 4 })
    await flushPromises()
    expect(wrapper.text()).toContain('v1.2.0 已下载')
    await click('退出并安装')
    expect(api.install).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('points portable builds to GitHub and shows a useful private-repository error', async () => {
    const { wrapper, api, click, report } = mountUpdate({ ...base, target: 'windows-x64-portable', status: 'available', release: { ...release, canDownload: false }, revision: 2 })
    await wrapper.get('button.update-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('下载 Windows 便携版')
    await click('前往 GitHub 下载')
    expect(api.openRelease).toHaveBeenCalledTimes(1)
    expect(api.download).not.toHaveBeenCalled()
    report({ ...base, status: 'error', problem: 'release-unavailable', revision: 3 })
    await flushPromises()
    expect(wrapper.text()).toContain('只读令牌')
    expect(wrapper.text()).not.toContain('404')
    wrapper.unmount()
  })
})
