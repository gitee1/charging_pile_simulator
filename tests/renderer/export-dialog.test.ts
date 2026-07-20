import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import ExportDialog from '../../src/renderer/src/components/ExportDialog.vue'
import { createLogsStore } from '../../src/renderer/src/stores/logs'

const success = (value: unknown) => ({ contractVersion: 'v1', operation: 'logExport', ok: true as const, value })

describe('approved log export dialog', () => {
  it('requires an explicit masked/unmasked choice and confirmation before a path-free export', async () => {
    const logExport = vi.fn(async () => success({ exported: true }))
    const store = createLogsStore({ logExport } as never)
    const wrapper = mount(ExportDialog, { props: { store, modelValue: true }, global: { plugins: [ElementPlus] } })
    await nextTick()
    const submit = wrapper.find('[data-testid="export-submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    await wrapper.find('input[value="unmasked"]').setValue(true)
    expect(submit.attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="export-confirm"] input').setValue(true)
    await submit.trigger('click')
    expect(logExport).toHaveBeenCalledWith({ kind: 'logs', redactSensitive: false })
    expect(JSON.stringify(logExport.mock.calls[0])).not.toMatch(/[A-Za-z]:\\|\bpath\b/i)
  })

  it('shows fail-closed masking errors and keeps the dialog open', async () => {
    const logExport = vi.fn(async () => ({ contractVersion: 'v1', operation: 'logExport', ok: false as const, error: { code: 'MASKING_FAILED', message: '未知报文无法安全脱敏' } }))
    const store = createLogsStore({ logExport } as never)
    const wrapper = mount(ExportDialog, { props: { store, modelValue: true }, global: { plugins: [ElementPlus] } })
    await nextTick()
    await wrapper.find('input[value="masked"]').setValue(true)
    await wrapper.find('[data-testid="export-confirm"] input').setValue(true)
    await wrapper.find('[data-testid="export-submit"]').trigger('click')
    expect(wrapper.text()).toContain('未知报文无法安全脱敏')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
  })
})
