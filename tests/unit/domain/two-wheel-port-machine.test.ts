import { describe, expect, it } from 'vitest'

import { TWO_WHEEL_STOP_REASON, TwoWheelPortMachine } from '../../../src/core/domain/two-wheel-port-machine'

describe('TwoWheelPortMachine', () => {
  it('keeps the documented port lifecycle and raw protocol units', () => {
    let now = Date.parse('2026-09-17T08:00:00.000Z')
    const machine = new TwoWheelPortMachine({ portNo: 2, now: () => now, gearPower: [1000], defaultDurationSeconds: 7_200, amountPerKwh: 1 })

    expect(machine.start({ source: 'local' })).toBe(true)
    now += 3_600_000
    expect(machine.snapshot()).toMatchObject({
      portNo: 2,
      phase: 'charging',
      status: 1,
      instantaneousPower: 1000,
      chargedEnergy: 100,
      amount: 10,
      gear: 1,
      startSource: 'local',
    })

    expect(machine.stop(1)).toBe(true)
    expect(machine.snapshot()).toMatchObject({ phase: 'settlement-pending', chargedEnergy: 100, amount: 10, stopReason: 1 })
    expect(machine.drainSettlement()).toMatchObject({ chargedEnergy: 100, amount: 10, endPower: 1000, stopReason: 1 })
    expect(machine.drainSettlement()).toMatchObject({ chargedEnergy: 100, amount: 10 })
    expect(machine.confirmSettlement()).toBe(true)
    expect(machine.snapshot()).toMatchObject({ phase: 'idle', chargedEnergy: 0, amount: 0, stopReason: 0 })
    expect(machine.drainSettlement()).toBeUndefined()
  })

  it('preserves energy and amount when raising and lowering power during an order', () => {
    let now = 0
    const machine = new TwoWheelPortMachine({ portNo: 3, now: () => now, gearPower: [1000, 3000] })
    expect(machine.setGear(2)).toBe(false)
    expect(machine.start({ source: 'remote', orderNo: '2026121016320443' })).toBe(true)

    now += 1_800_000
    expect(machine.setGear(2)).toBe(true)
    expect(machine.snapshot()).toMatchObject({ orderNo: '2026121016320443', gear: 2, instantaneousPower: 3000, chargedEnergy: 50, amount: 5 })

    now += 900_000
    expect(machine.setGear(1)).toBe(true)
    expect(machine.snapshot()).toMatchObject({ gear: 1, instantaneousPower: 1000, chargedEnergy: 125, amount: 12 })

    now += 180_000
    expect(machine.stop(TWO_WHEEL_STOP_REASON.REMOTE)).toBe(true)
    expect(machine.setGear(2)).toBe(false)
    expect(machine.drainSettlement()).toMatchObject({ chargedEnergy: 130, amount: 13, gear: 1, endPower: 1000 })
  })

  it('keeps fractional energy when the active power table changes', () => {
    let now = 0
    const machine = new TwoWheelPortMachine({ portNo: 3, now: () => now, gearPower: [1000, 2000] })
    expect(machine.start({ source: 'remote', chargeType: 1, durationOrEnergy: 1 })).toBe(true)

    now += 18_000 // 0.5 Wh at 100 W.
    machine.updateGearPower([2000, 3000])
    expect(machine.snapshot()).toMatchObject({ instantaneousPower: 2000, chargedEnergy: 0 })

    now += 9_000 // Another 0.5 Wh at 200 W; the order has reached its target.
    expect(machine.setGear(2)).toBe(false)
    expect(machine.drainSettlement()).toMatchObject({ chargedEnergy: 1, gear: 1, endPower: 2000, stopReason: TWO_WHEEL_STOP_REASON.ENERGY_COMPLETE })
  })

  it('settles emergency stops and rejects VIN-only start semantics at the runtime boundary', () => {
    const machine = new TwoWheelPortMachine({ portNo: 1 })
    expect(machine.start({ source: 'card', cardNo: 0x11223344 })).toBe(true)
    expect(machine.emergencyStop()).toBe(true)
    expect(machine.snapshot()).toMatchObject({ phase: 'settlement-pending', emergencyStopped: true, stopReason: 3 })
    expect(machine.start({ source: 'remote' })).toBe(false)
    expect(machine.resetEmergencyStop()).toBe(true)
    expect(machine.start({ source: 'remote' })).toBe(false)
    expect(machine.confirmSettlement()).toBe(true)
    expect(machine.start({ source: 'remote' })).toBe(true)
  })
})
