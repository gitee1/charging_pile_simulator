import { describe, expect, it, vi } from 'vitest'

import {
  GunActionCommandSchema,
  RuntimeCommandService,
} from '../../../src/main/services/runtime-command-service'

const command = (value: Record<string, unknown>) => value

function harness(overrides: Record<string, unknown> = {}) {
  const pile = {
    takeGun: vi.fn().mockResolvedValue(true), returnGun: vi.fn().mockResolvedValue(true),
    plugIn: vi.fn().mockResolvedValue(true), unplug: vi.fn().mockResolvedValue(true),
    beginAuthorization: vi.fn().mockResolvedValue(true), localStop: vi.fn().mockResolvedValue(true),
    emergencyStop: vi.fn().mockResolvedValue(true), resetEmergencyStop: vi.fn().mockResolvedValue(true),
    setFault: vi.fn().mockResolvedValue(true), clearFault: vi.fn().mockResolvedValue(true),
    start: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined),
  }
  const runner = { mode: 'MANUAL', pileType: 'DC', nextStage: vi.fn(), injectFault: vi.fn().mockResolvedValue(undefined) }
  const service = new RuntimeCommandService({
    runtimeLookup: { getPile: vi.fn().mockReturnValue(pile) },
    scenarioLookup: { getRunner: vi.fn().mockReturnValue(runner) },
    ...overrides,
  })
  return { service, pile, runner }
}

describe('RuntimeCommandService', () => {
  it.each([
    ['take', 'takeGun'], ['return', 'returnGun'], ['plug', 'plugIn'], ['unplug', 'unplug'],
  ])('maps physical %s through the pile runtime', async (commandName, method) => {
    const { service, pile } = harness()
    const result = await service.execute(command({ pileCode: 'P1', gunCode: '01', command: commandName }))
    expect(result).toMatchObject({ accepted: true, status: 'accepted' })
    expect(pile[method as keyof typeof pile]).toHaveBeenCalledWith('01')
  })

  it.each([
    ['card', 'CARD-1'], ['vin', 'VIN-1'],
  ])('maps %s start through beginAuthorization', async (method, credential) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'start', method, credential }))
    expect(pile.beginAuthorization).toHaveBeenCalledWith('01', method, credential)
  })

  it.each([
    ['local-stop', 'localStop'], ['emergency-stop', 'emergencyStop'], ['reset', 'resetEmergencyStop'],
  ])('maps %s safely', async (commandName, method) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: 'P1', gunCode: '01', command: commandName }))
    expect(pile[method as keyof typeof pile]).toHaveBeenCalledWith('01')
  })

  it.each(['device-fault', 'module-fault', 'temperature', 'electronic-lock'])('maps fault %s and clear', async (reason) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'fault', reason }))
    await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'clear-fault' }))
    expect(pile.setFault).toHaveBeenCalledWith('01', reason)
    expect(pile.clearFault).toHaveBeenCalledWith('01')
  })

  it.each(['disconnect', 'recover', 'restart'])('maps pile lifecycle %s', async (commandName) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: 'P1', command: commandName }))
    expect(commandName === 'disconnect' ? pile.stop : commandName === 'recover' ? pile.start : pile.start).toHaveBeenCalled()
  })

  it('allows BMS_READY only for DC manual and advances the scenario', async () => {
    const { service, runner } = harness()
    const result = await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'BMS_READY' }))
    expect(result).toMatchObject({ accepted: true })
    expect(runner.nextStage).toHaveBeenCalledWith({ pileId: 'P1', gunId: '01', pileType: 'DC' })
  })

  it('rejects BMS_READY for AC and BMS_ABNORMAL accepts only timeout or abort', async () => {
    const { service } = harness({ scenarioLookup: { getRunner: vi.fn().mockReturnValue({ mode: 'MANUAL', pileType: 'AC', nextStage: runnerless, injectFault: vi.fn() }) } })
    const ac = await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'BMS_READY' }))
    expect(ac).toMatchObject({ accepted: false, reason: expect.any(String) })
    const bad = await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'BMS_ABNORMAL', reason: 'BMS_TIMEOUT' }))
    expect(bad.accepted).toBe(false)
    function runnerless(): void {}
  })

  it('uses existing fault entries for DC BMS abnormal and returns stable Chinese rejection', async () => {
    const { service, runner } = harness()
    const result = await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'BMS_ABNORMAL', reason: 'BMS_TIMEOUT' }))
    expect(result).toMatchObject({ accepted: true })
    expect(runner.injectFault).toHaveBeenCalledWith(
      { kind: 'CURRENT_GUN', target: { pileId: 'P1', gunId: '01', pileType: 'DC' } },
      { type: 'BMS_TIMEOUT', durationMs: 0 },
    )
    const missing = new RuntimeCommandService({ runtimeLookup: { getPile: vi.fn().mockReturnValue(undefined) }, scenarioLookup: { getRunner: vi.fn() } })
    const rejected = await missing.execute(command({ pileCode: 'missing', gunCode: '01', command: 'take' }))
    expect(rejected).toMatchObject({ accepted: false, status: 'rejected', reason: expect.stringMatching(/[\u4e00-\u9fff]/) })
  })

  it('maps BMS charging abort to the existing CHARGING_ABORT entry', async () => {
    const { service, runner } = harness()
    await service.execute(command({ pileCode: 'P1', gunCode: '01', command: 'BMS_ABNORMAL', reason: 'CHARGING_ABORT' }))
    expect(runner.injectFault).toHaveBeenCalledWith(
      { kind: 'CURRENT_GUN', target: { pileId: 'P1', gunId: '01', pileType: 'DC' } },
      { type: 'CHARGING_ABORT', reason: 'bms-status-timeout' },
    )
  })

  it('strictly rejects unknown command fields and invalid identifiers', () => {
    expect(() => GunActionCommandSchema.parse({ pileCode: 'P1', gunCode: '01', command: 'take', extra: true })).toThrow()
    expect(() => GunActionCommandSchema.parse({ pileCode: '', gunCode: '01', command: 'take' })).toThrow()
  })
})
