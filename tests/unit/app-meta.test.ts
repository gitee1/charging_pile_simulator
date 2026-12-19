import { describe, expect, it } from 'vitest'

import { APP_DATA_DIRECTORY, APP_ID, APP_NAME } from '../../src/core/app-meta'

describe('application metadata', () => {
  it('defines the stable application identity', () => {
    expect(APP_ID).toBe('com.electron.ykc-charger-simulator')
    expect(APP_NAME).toBe('充电桩模拟器')
    expect(APP_DATA_DIRECTORY).toBe('ykc-charger-simulator')
  })
})
