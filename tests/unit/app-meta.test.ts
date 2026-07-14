import { describe, expect, it } from 'vitest'

import { APP_ID, APP_NAME } from '../../src/core/app-meta'

describe('application metadata', () => {
  it('defines the stable application identity', () => {
    expect(APP_ID).toBe('com.local.ykc.charger-simulator')
    expect(APP_NAME).toBe('云快充桩模拟器')
  })
})
