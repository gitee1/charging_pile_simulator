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
    beginAuthorization: vi.fn().mockResolvedValue(true), localStart: vi.fn().mockResolvedValue(true), localStop: vi.fn().mockResolvedValue(true),
    emergencyStop: vi.fn().mockResolvedValue(true), resetEmergencyStop: vi.fn().mockResolvedValue(true),
    setFault: vi.fn().mockResolvedValue(true), clearFault: vi.fn().mockResolvedValue(true),
    start: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined),
  }
  const runner = { nextStage: vi.fn(), injectFault: vi.fn().mockResolvedValue(undefined) }
  const service = new RuntimeCommandService({
    runtimeLookup: { getPile: vi.fn().mockReturnValue(pile) },
    scenarioLookup: { getRunner: vi.fn().mockReturnValue(runner), getMetadata: vi.fn().mockReturnValue({ mode: 'MANUAL', pileType: 'DC' }) },
    ...overrides,
  })
  return { service, pile, runner }
}

describe('RuntimeCommandService', () => {
  it.each([
    ['take', 'takeGun'], ['return', 'returnGun'], ['plug', 'plugIn'], ['unplug', 'unplug'],
  ])('maps physical %s through the pile runtime', async (commandName, method) => {
    const { service, pile } = harness()
    const result = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: commandName }))
    expect(result).toMatchObject({ accepted: true, status: 'accepted' })
    expect(pile[method as keyof typeof pile]).toHaveBeenCalledWith('01')
  })

  it.each([
    ['card', '0011223344556677', Buffer.from('0011223344556677', 'hex')],
    ['vin', 'LSV12345678901234', 'LSV12345678901234'],
  ] as const)('maps %s start through beginAuthorization', async (method, credential, expected) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'start', method, credential }))
    expect(pile.beginAuthorization).toHaveBeenCalledWith('01', method, expected)
  })

  it.each([
    ['card', '001122334455667'],
    ['card', '00112233445566GG'],
    ['vin', '0011223344556677'],
    ['vin', 'LSV1234567890123\n'],
  ])('rejects invalid %s credentials before calling the runtime', async (method, credential) => {
    const { service, pile } = harness()
    const result = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'start', method, credential }))
    expect(result).toMatchObject({ accepted: false, reason: '命令格式无效' })
    expect(pile.beginAuthorization).not.toHaveBeenCalled()
  })

  it.each([
    ['local-start', 'localStart'], ['local-stop', 'localStop'], ['emergency-stop', 'emergencyStop'], ['reset', 'resetEmergencyStop'],
  ])('maps %s safely', async (commandName, method) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: commandName }))
    expect(pile[method as keyof typeof pile]).toHaveBeenCalledWith('01')
  })

  it('rejects two-wheel gear commands for a runtime without that control', async () => {
    const { service } = harness()
    const result = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'set-two-wheel-gear', gear: 2 }))
    expect(result).toMatchObject({ accepted: false, reason: '仅两轮桩支持切换功率档位' })
  })

  it('returns the concrete runtime rejection reason instead of a generic state error', async () => {
    const { service, pile } = harness()
    pile.emergencyStop.mockRejectedValueOnce(new Error('急停已触发'))

    await expect(service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'emergency-stop' }))).resolves.toEqual({
      accepted: false,
      status: 'rejected',
      reason: '急停已触发',
    })
  })

  it('keeps user-facing runtime rejection reasons in Chinese', async () => {
    const { service, pile } = harness()
    pile.start.mockRejectedValueOnce(new Error('Bill retry repository is closed'))

    await expect(service.execute(command({ pileCode: '12345678901234', command: 'recover' }))).resolves.toEqual({
      accepted: false,
      status: 'rejected',
      reason: '运行控制失败，请稍后重试',
    })
  })

  it.each(['device-fault', 'module-fault', 'temperature', 'electronic-lock'])('maps fault %s and clear', async (reason) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'fault', reason }))
    await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'clear-fault' }))
    expect(pile.setFault).toHaveBeenCalledWith('01', reason)
    expect(pile.clearFault).toHaveBeenCalledWith('01')
  })

  it.each(['disconnect', 'recover', 'restart'])('maps pile lifecycle %s', async (commandName) => {
    const { service, pile } = harness()
    await service.execute(command({ pileCode: '12345678901234', command: commandName }))
    expect(commandName === 'disconnect' ? pile.stop : commandName === 'recover' ? pile.start : pile.start).toHaveBeenCalled()
    if (commandName === 'restart') expect(pile.stop.mock.invocationCallOrder[0]).toBeLessThan(pile.start.mock.invocationCallOrder[0])
  })

  it('allows BMS_READY only for DC manual and advances the scenario', async () => {
    const { service, runner } = harness()
    const result = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'BMS_READY' }))
    expect(result).toMatchObject({ accepted: true })
    expect(runner.nextStage).toHaveBeenCalledWith({ pileId: '12345678901234', gunId: '01', pileType: 'DC' })
  })

  it('rejects BMS_READY for AC and BMS_ABNORMAL accepts only timeout or abort', async () => {
    const { service } = harness({ scenarioLookup: { getRunner: vi.fn().mockReturnValue({ nextStage: runnerless, injectFault: vi.fn() }), getMetadata: vi.fn().mockReturnValue({ mode: 'MANUAL', pileType: 'AC' }) } })
    const ac = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'BMS_READY' }))
    expect(ac).toMatchObject({ accepted: false, reason: expect.any(String) })
    for (const reason of ['BMS_TIMEOUT', 'CHARGING_ABORT']) {
      const bad = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'BMS_ABNORMAL', reason }))
      expect(bad.accepted).toBe(false)
    }
    function runnerless(): void {}
  })

  it('uses existing fault entries for DC BMS abnormal and returns stable Chinese rejection', async () => {
    const { service, runner } = harness()
    const result = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'BMS_ABNORMAL', reason: 'BMS_TIMEOUT' }))
    expect(result).toMatchObject({ accepted: true })
    expect(runner.injectFault).toHaveBeenCalledWith(
      { kind: 'CURRENT_GUN', target: { pileId: '12345678901234', gunId: '01', pileType: 'DC' } },
      { type: 'BMS_TIMEOUT', durationMs: 1000 },
    )
    const missing = new RuntimeCommandService({ runtimeLookup: { getPile: vi.fn().mockReturnValue(undefined) }, scenarioLookup: { getRunner: vi.fn(), getMetadata: vi.fn() } })
    const rejected = await missing.execute(command({ pileCode: 'missing', gunCode: '01', command: 'take' }))
    expect(rejected).toMatchObject({ accepted: false, status: 'rejected', reason: expect.stringMatching(/[\u4e00-\u9fff]/) })
  })

  it('maps BMS charging abort to the existing CHARGING_ABORT entry', async () => {
    const { service, runner } = harness()
    await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'BMS_ABNORMAL', reason: 'CHARGING_ABORT' }))
    expect(runner.injectFault).toHaveBeenCalledWith(
      { kind: 'CURRENT_GUN', target: { pileId: '12345678901234', gunId: '01', pileType: 'DC' } },
      { type: 'CHARGING_ABORT', reason: 'bms-status-timeout' },
    )
  })

  it('rejects BMS_READY outside manual mode', async () => {
    const { service, runner } = harness({ scenarioLookup: { getRunner: vi.fn().mockReturnValue({ nextStage: vi.fn(), injectFault: vi.fn() }), getMetadata: vi.fn().mockReturnValue({ mode: 'AUTO', pileType: 'DC' }) } })
    const result = await service.execute(command({ pileCode: '12345678901234', gunCode: '01', command: 'BMS_READY' }))
    expect(result.accepted).toBe(false)
    expect(runner.nextStage).not.toHaveBeenCalled()
  })

  it('strictly rejects unknown command fields and invalid identifiers', () => {
    expect(() => GunActionCommandSchema.parse({ pileCode: '12345678901234', gunCode: '01', command: 'take', extra: true })).toThrow()
    expect(() => GunActionCommandSchema.parse({ pileCode: '', gunCode: '01', command: 'take' })).toThrow()
    expect(GunActionCommandSchema.safeParse({ pileCode: '12345678901234', gunCode: '01', command: 'bogus' }).success).toBe(false)
    expect(GunActionCommandSchema.safeParse({ pileCode: '12345678901234', gunCode: '01', command: 'fault', reason: 'bogus' }).success).toBe(false)
    expect(GunActionCommandSchema.safeParse({ pileCode: 'abc', gunCode: '01', command: 'take' }).success).toBe(false)
    expect(GunActionCommandSchema.safeParse({ pileCode: '1234567890123', gunCode: '01', command: 'take' }).success).toBe(false)
    expect(GunActionCommandSchema.safeParse({ pileCode: '12345678901234', gunCode: 'x', command: 'take' }).success).toBe(false)
    expect(GunActionCommandSchema.safeParse({ pileCode: ' 12345678901234 ', gunCode: '01', command: 'take' }).success).toBe(false)
  })
})
