import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import { parseRequest } from '../../src/shared/ipc-contract'
import { CHARGING_ABORT_REASONS, PROTOCOL_STOP_REASONS, STARTUP_FAILURE_REASONS } from '../../src/core/domain/scenario-fault'
import FaultDrawer, { CHARGING_ABORT_OPTIONS, FAULT_TYPES, START_FAILURE_OPTIONS, STOP_REASON_OPTIONS } from '../../src/renderer/src/components/FaultDrawer.vue'
import { createScenariosStore } from '../../src/renderer/src/stores/scenarios'

const target = { pileId: '12345678901234', gunId: '01', pileType: 'DC' as const }
const scope = { kind: 'CURRENT_GUN' as const, target }
const validFaults = [
  { type: 'START_FAILURE', timing: 'IMMEDIATE' }, { type: 'CHARGING_ABORT', reason: 'device-fault' }, { type: 'EMERGENCY_STOP' },
  { type: 'BMS_TIMEOUT', durationMs: 0 }, { type: 'CRC_CORRUPTION' }, { type: 'SPLIT_WRITE', parts: 2 }, { type: 'MERGE_FRAME' },
  { type: 'OMIT_FRAME', role: 'ACTIVE', messageType: 0x03 }, { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 0 }, { type: 'BILL_DELAY', delayMs: 0 },
  { type: 'DUPLICATE_BILL' }, { type: 'WRONG_TRANSACTION_ID', value: '12345678901234567890123456789012' },
  { type: 'WRONG_STOP_REASON', value: 0x40 }, { type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 0, amount: 0 },
] as const

const success = (value: unknown) => ({ contractVersion: 'v1', operation: 'injectFault', ok: true as const, value })

describe('fault drawer', () => {
  it('uses the shared strict discriminator contract at the IPC boundary', () => {
    for (const fault of validFaults) expect(parseRequest('injectFault', { scope, fault }).ok, fault.type).toBe(true)
    expect(parseRequest('injectFault', { scope, fault: { type: 'BMS_TIMEOUT', durationMs: 300001 } }).ok).toBe(false)
    expect(parseRequest('injectFault', { scope, fault: { type: 'SPLIT_WRITE', parts: 1 } }).ok).toBe(false)
    expect(parseRequest('injectFault', { scope, fault: { type: 'WRONG_TRANSACTION_ID', value: 'x' } }).ok).toBe(false)
    expect(parseRequest('injectFault', { scope, fault: { type: 'UNSUPPORTED' } }).ok).toBe(false)
  })

  it('renders every supported fault in four groups and no unsupported controls', () => {
    const store = createScenariosStore({} as never)
    const wrapper = mount(FaultDrawer, { props: { store, target }, global: { plugins: [ElementPlus] } })
    expect(FAULT_TYPES).toEqual(validFaults.map(({ type }) => type))
    for (const type of FAULT_TYPES) expect(wrapper.find(`[data-fault-type="${type}"]`).exists(), type).toBe(true)
    for (const group of ['业务 / 设备', 'BMS', '传输', '账单']) expect(wrapper.text()).toContain(group)
    expect(wrapper.text()).not.toContain('任意原始报文')
    expect(wrapper.text()).toContain('一次性')
    expect(START_FAILURE_OPTIONS).toEqual(STARTUP_FAILURE_REASONS)
    expect(CHARGING_ABORT_OPTIONS).toEqual(CHARGING_ABORT_REASONS)
    expect(STOP_REASON_OPTIONS).toEqual(PROTOCOL_STOP_REASONS)
  })

  it('hides BMS faults for AC and provides all period bucket inputs and a bounded stop menu', async () => {
    const store = createScenariosStore({} as never)
    const ac = mount(FaultDrawer, { props: { store, target: { ...target, pileType: 'AC' } }, global: { plugins: [ElementPlus] } })
    expect(ac.find('[data-fault-type="BMS_TIMEOUT"]').exists()).toBe(false)
    const dc = mount(FaultDrawer, { props: { store, target }, global: { plugins: [ElementPlus] } })
    await dc.find('[data-fault-type="ILLEGAL_PERIOD_TOTALS"]').trigger('click')
    expect(dc.findAll('[data-period-bucket]')).toHaveLength(8)
    await dc.find('[data-fault-type="WRONG_STOP_REASON"]').trigger('click')
    expect(dc.find('[data-testid="stop-reason-select"]').exists()).toBe(true)
    expect(dc.find('[data-testid="stop-reason-raw-input"]').exists()).toBe(false)
  })

  it('sends current-gun and confirmed same-type commands and displays applied/queued/rejected', async () => {
    const injectFault = vi.fn()
      .mockResolvedValueOnce(success({ status: 'applied' }))
      .mockResolvedValueOnce(success({ status: 'queued' }))
      .mockResolvedValueOnce(success({ status: 'rejected', reason: '当前阶段不允许' }))
    const store = createScenariosStore({ injectFault } as never)
    await store.injectFault(scope, { type: 'CRC_CORRUPTION' })
    expect(store.notice).toContain('已应用')
    await store.injectFault({ kind: 'ALL_SAME_TYPE', target }, { type: 'DUPLICATE_BILL' })
    expect(store.notice).toContain('已排队')
    await store.injectFault(scope, { type: 'OMIT_FRAME', role: 'ACTIVE', messageType: 0x03 })
    expect(store.error).toContain('当前阶段不允许')
    expect(injectFault).toHaveBeenNthCalledWith(1, { scope, fault: { type: 'CRC_CORRUPTION' } })
    expect(injectFault).toHaveBeenNthCalledWith(2, { scope: { kind: 'ALL_SAME_TYPE', target }, fault: { type: 'DUPLICATE_BILL' } })
  })
})
