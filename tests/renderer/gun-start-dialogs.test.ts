import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { parseRequest } from '../../src/shared/ipc-contract'
import CardStartDialog from '../../src/renderer/src/components/CardStartDialog.vue'
import VinStartDialog from '../../src/renderer/src/components/VinStartDialog.vue'
import { createGunsStore } from '../../src/renderer/src/stores/guns'

const success = (operation: string, value: unknown) => ({ contractVersion: 'v1', operation, ok: true as const, value })

describe('gun start dialogs', () => {
  it('accepts exactly 16 HEX card characters and submits a named card request', async () => {
    const api = { startByCard: vi.fn(async () => success('startByCard', { accepted: true, status: 'accepted' })), getSnapshot: vi.fn(async () => success('getSnapshot', { revision: 1, piles: [] })) }
    const store = createGunsStore(api as never)
    const wrapper = mount(CardStartDialog, { props: { modelValue: true, pileCode: '12345678901234', gunCode: '01', store }, global: { plugins: [ElementPlus] } })
    await nextTick()
    await wrapper.find('input[aria-label="物理卡号"]').setValue('00112233445566gg')
    await wrapper.find('[data-testid="card-start-submit"]').trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('物理卡号必须是 16 位 HEX')
    expect(api.startByCard).not.toHaveBeenCalled()
    await wrapper.find('input[aria-label="物理卡号"]').setValue('00112233445566aa')
    await wrapper.find('[data-testid="card-start-submit"]').trigger('click')
    await flushPromises()
    expect(api.startByCard).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01', card: '00112233445566AA' })
  })

  it('accepts exactly 17 printable non-NUL ASCII VIN characters', async () => {
    const api = { startByVin: vi.fn(async () => success('startByVin', { accepted: true, status: 'accepted' })), getSnapshot: vi.fn(async () => success('getSnapshot', { revision: 1, piles: [] })) }
    const store = createGunsStore(api as never)
    const wrapper = mount(VinStartDialog, { props: { modelValue: true, pileCode: '12345678901234', gunCode: '01', store }, global: { plugins: [ElementPlus] } })
    await nextTick()
    await wrapper.find('input[aria-label="车辆 VIN"]').setValue('1234567890123456')
    await wrapper.find('[data-testid="vin-start-submit"]').trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('VIN 必须是 17 位可打印 ASCII')
    expect(api.startByVin).not.toHaveBeenCalled()
    await wrapper.find('input[aria-label="车辆 VIN"]').setValue('LDC613P23A1234567')
    await wrapper.find('[data-testid="vin-start-submit"]').trigger('click')
    await flushPromises()
    expect(api.startByVin).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01', vin: 'LDC613P23A1234567' })
  })

  it('uses the eight-character HEX card contract for two-wheel ports', async () => {
    const api = { startByCard: vi.fn(async () => success('startByCard', { accepted: true, status: 'accepted' })), getSnapshot: vi.fn(async () => success('getSnapshot', { revision: 1, piles: [] })) }
    const store = createGunsStore(api as never)
    const wrapper = mount(CardStartDialog, { props: { modelValue: true, pileCode: '12345678901234', gunCode: '01', protocolFamily: 'TWO_WHEEL', store }, global: { plugins: [ElementPlus] } })
    await nextTick()
    await wrapper.find('input[aria-label="物理卡号"]').setValue('001122')
    await wrapper.find('[data-testid="card-start-submit"]').trigger('click')
    expect(wrapper.text()).toContain('物理卡号必须是 8 位 HEX')
    await wrapper.find('input[aria-label="物理卡号"]').setValue('00112233')
    await wrapper.find('[data-testid="card-start-submit"]').trigger('click')
    await flushPromises()
    expect(api.startByCard).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01', card: '00112233' })
  })

  it('enforces card, VIN and four device faults again at the main IPC boundary', () => {
    expect(parseRequest('startByCard', { pileId: '12345678901234', gunId: '01', card: '00112233445566AA' }).ok).toBe(true)
    expect(parseRequest('startByCard', { pileId: '12345678901234', gunId: '01', card: 'short' }).ok).toBe(false)
    expect(parseRequest('startByVin', { pileId: '12345678901234', gunId: '01', vin: 'LDC613P23A1234567' }).ok).toBe(true)
    expect(parseRequest('startByVin', { pileId: '12345678901234', gunId: '01', vin: `LDC613P23A123456\0` }).ok).toBe(false)
    for (const fault of ['device', 'module', 'temperature', 'lock']) expect(parseRequest('deviceFault', { pileId: '12345678901234', gunId: '01', fault }).ok, fault).toBe(true)
    expect(parseRequest('deviceFault', { pileId: '12345678901234', gunId: '01', fault: 'bms-timeout' }).ok).toBe(false)
  })
})
