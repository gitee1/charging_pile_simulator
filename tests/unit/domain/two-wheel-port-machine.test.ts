import { describe, expect, it } from 'vitest'

import { TwoWheelPortMachine } from '../../../src/core/domain/two-wheel-port-machine'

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
