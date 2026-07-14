import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import App from '../../src/renderer/src/App.vue'

describe('App', () => {
  it('renders the application name', () => {
    const wrapper = mount(App)

    expect(wrapper.get('h1').text()).toBe('云快充桩模拟器')
  })
})
