import { describe, expect, it } from 'vitest'

import { createModelCode, createPileCode, createGunCode } from '../../../src/core/protocol/messages'
import { PlatformSettingsState } from '../../../src/main/runtime/platform-settings-state'

const pileCode = createPileCode('10000000000001')
const gunCode = createGunCode('01')
const model = {
  modelCode: createModelCode('0001'),
  sharpElectricityRate: 1n as never, sharpServiceRate: 1n as never,
  peakElectricityRate: 1n as never, peakServiceRate: 1n as never,
  flatElectricityRate: 1n as never, flatServiceRate: 1n as never,
  valleyElectricityRate: 1n as never, valleyServiceRate: 1n as never,
  lossPercent: 0 as never, periods: Array(48).fill(0) as never,
}

describe('platform settings state', () => {
  it('owns immutable effective values and bounds history', () => {
    const state = new PlatformSettingsState({ pileCode, gunCodes: [gunCode], billingModel: model, historyLimit: 2 })
    const card = Buffer.from('0123456789abcdef', 'hex')
    state.applyBalance({ pileCode, gunCode, physicalCard: card, balance: 123n }, 10, Buffer.from('42', 'hex'))
    state.applyWork({ pileCode, permission: 1, powerPercent: 50 }, 11, Buffer.from('52', 'hex'))
    state.applyTime({ pileCode, time: new Date(20_000) }, 12, Buffer.from('56', 'hex'), 2_000)

    const snapshot = state.snapshot()
    card.fill(0)
    expect(snapshot).toMatchObject({ workAllowed: true, powerPercent: 50, platformClockOffsetMs: 2_000 })
    expect(snapshot.balances[0]).toMatchObject({ gunCode, physicalCardHex: '0123456789abcdef', balance: '123' })
    expect(snapshot.history).toHaveLength(2)
    expect(snapshot.history[0]).toMatchObject({ frameType: 0x52, receivedAt: 11, result: 'applied', rawFrameHex: '52' })
    expect(() => (snapshot.history as unknown as unknown[]).push({})).toThrow()
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot)
  })

  it('records invalid pile, gun, card, power and model values without applying them', () => {
    const state = new PlatformSettingsState({ pileCode, gunCodes: [gunCode], billingModel: model })
    const before = state.snapshot()
    state.applyBalance({ pileCode: createPileCode('10000000000002'), gunCode, physicalCard: Buffer.alloc(8), balance: 1n }, 1, Buffer.alloc(0))
    state.applyBalance({ pileCode, gunCode: createGunCode('02'), physicalCard: Buffer.alloc(8), balance: 1n }, 2, Buffer.alloc(0))
    state.applyBalance({ pileCode, gunCode, physicalCard: Buffer.alloc(7), balance: 1n }, 3, Buffer.alloc(0))
    state.applyWork({ pileCode, permission: 1, powerPercent: 29 }, 4, Buffer.alloc(0))
    state.applyBillingModel({ ...model, pileCode, periods: [] as never }, 5, Buffer.alloc(0))

    const after = state.snapshot()
    expect(after.balances).toEqual(before.balances)
    expect(after.powerPercent).toBe(before.powerPercent)
    expect(after.billingModel).toEqual(before.billingModel)
    expect(after.history.slice(-5).every((item) => item.result === 'failure')).toBe(true)
  })

  it('uses a serializable immutable null prior for an unseen card on success and validation failure', () => {
    const success = new PlatformSettingsState({ pileCode, gunCodes: [gunCode], billingModel: model })
    success.applyBalance({ pileCode, gunCode, physicalCard: Buffer.alloc(8, 1), balance: 10n }, 1, Buffer.from('42', 'hex'))
    const successSnapshot = success.snapshot()
    const successHistory = successSnapshot.history.at(-1)!
    expect(successHistory.prior).toBeNull()
    expect(successHistory.next).toMatchObject({ balance: '10' })
    expect(() => { (successHistory.next as { balance: string }).balance = '20' }).toThrow()
    const successRoundTrip = JSON.parse(JSON.stringify(successSnapshot)) as typeof successSnapshot
    expect(successRoundTrip.history.at(-1)).toHaveProperty('prior', null)
    expect(successRoundTrip.history.at(-1)).toHaveProperty('next')

    const failure = new PlatformSettingsState({ pileCode, gunCodes: [gunCode], billingModel: model })
    failure.applyBalance({ pileCode, gunCode, physicalCard: Buffer.alloc(8, 2), balance: -1n }, 2, Buffer.from('42', 'hex'))
    const failureSnapshot = failure.snapshot()
    expect(failureSnapshot.balances).toEqual([])
    expect(failureSnapshot.history.at(-1)).toMatchObject({ prior: null, next: null, result: 'failure' })
    const failureRoundTrip = JSON.parse(JSON.stringify(failureSnapshot)) as typeof failureSnapshot
    expect(failureRoundTrip.history.at(-1)).toMatchObject({ prior: null, next: null })
  })
})
