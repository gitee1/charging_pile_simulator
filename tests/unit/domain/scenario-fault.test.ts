import { describe, expect, it } from 'vitest'

import {
  BMS_START_FAILURE_REASONS,
  CHARGING_ABORT_REASONS,
  PROTOCOL_STOP_REASONS,
  TRANSPORT_FAULT_TYPES,
  injectFaultCommandSchema,
  scenarioFaultSchema,
  scenarioScopeSchema,
  transportFaultSchema,
} from '../../../src/core/domain/scenario-fault'

const dcTarget = { pileId: 'dc-1', gunId: '01', pileType: 'DC' as const }
const acTarget = { pileId: 'ac-1', gunId: '01', pileType: 'AC' as const }
const validFaults = [
  { type: 'START_FAILURE', timing: 'IMMEDIATE' },
  { type: 'START_FAILURE', timing: 'NEXT_STAGE', reason: 'bms-not-ready' },
  { type: 'CHARGING_ABORT', reason: 'device-fault' },
  { type: 'CHARGING_ABORT', reason: 'bms-handshake-timeout' },
  { type: 'EMERGENCY_STOP' },
  { type: 'BMS_TIMEOUT', durationMs: 300_000 },
  { type: 'CRC_CORRUPTION' },
  { type: 'SPLIT_WRITE', parts: 64 },
  { type: 'MERGE_FRAME' },
  { type: 'OMIT_FRAME', role: 'ACTIVE', messageType: 0x03 },
  { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 300_000 },
  { type: 'BILL_DELAY', delayMs: 86_400_000 },
  { type: 'DUPLICATE_BILL' },
  { type: 'WRONG_TRANSACTION_ID', value: '12345678901234567890123456789012' },
  { type: 'WRONG_STOP_REASON', value: 0x40 },
  {
    type: 'ILLEGAL_PERIOD_TOTALS',
    energyKwh: 429_496.7295,
    amount: 0,
    buckets: {
      sharp: {
        energyTenThousandths: '0',
        amountTenThousandths: '4294967295',
      },
    },
  },
] as const

describe('scenarioFaultSchema', () => {
  it.each(validFaults)('accepts $type', (fault) => {
    expect(scenarioFaultSchema.parse(fault)).toEqual(fault)
  })

  it.each([
    { type: 'BMS_TIMEOUT', durationMs: 0 },
    { type: 'BMS_TIMEOUT', durationMs: 300_000 },
    { type: 'BILL_DELAY', delayMs: 0 },
    { type: 'BILL_DELAY', delayMs: 86_400_000 },
    { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 0 },
    { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 300_000 },
    { type: 'SPLIT_WRITE', parts: 2 },
    { type: 'SPLIT_WRITE', parts: 64 },
  ] as const)('accepts bounded parameter endpoint for $type', (fault) => {
    expect(scenarioFaultSchema.parse(fault)).toEqual(fault)
  })

  it.each(PROTOCOL_STOP_REASONS)('accepts selectable V1.6 stop reason %s', (value) => {
    expect(scenarioFaultSchema.parse({ type: 'WRONG_STOP_REASON', value })).toEqual({
      type: 'WRONG_STOP_REASON', value,
    })
  })

  it('accepts exact four-decimal totals that are not binary floating-point integers', () => {
    const fault = {
      type: 'ILLEGAL_PERIOD_TOTALS' as const,
      energyKwh: 0.0003,
      amount: 0.0003,
    }
    expect(scenarioFaultSchema.parse(fault)).toEqual(fault)
  })

  it.each([
    { type: 'BMS_TIMEOUT', durationMs: -1 },
    { type: 'BMS_TIMEOUT', durationMs: 300_001 },
    { type: 'BMS_TIMEOUT', durationMs: 1.5 },
    { type: 'BILL_DELAY', delayMs: -1 },
    { type: 'BILL_DELAY', delayMs: 86_400_001 },
    { type: 'PLATFORM_RESPONSE_DELAY', delayMs: -1 },
    { type: 'PLATFORM_RESPONSE_DELAY', delayMs: 300_001 },
    { type: 'SPLIT_WRITE', parts: 1 },
    { type: 'SPLIT_WRITE', parts: 65 },
    { type: 'SPLIT_WRITE', parts: 2.5 },
  ])('rejects bounded integer fault parameters: $type', (fault) => {
    expect(() => scenarioFaultSchema.parse(fault)).toThrow()
  })

  it.each([
    '1234567890123456789012345678901',
    '123456789012345678901234567890123',
    '1234567890123456789012345678901x',
  ])('rejects invalid transaction id %s', (value) => {
    expect(() => scenarioFaultSchema.parse({ type: 'WRONG_TRANSACTION_ID', value })).toThrow()
  })

  it.each([0, 0x46, 0x60, 0x90, 255, 1.5])('rejects unsupported stop reason %s', (value) => {
    expect(() => scenarioFaultSchema.parse({ type: 'WRONG_STOP_REASON', value })).toThrow()
  })

  it.each([
    { energyKwh: Number.NaN, amount: 0 },
    { energyKwh: Number.POSITIVE_INFINITY, amount: 0 },
    { energyKwh: -0.0001, amount: 0 },
    { energyKwh: 0.00001, amount: 0 },
    { energyKwh: 429_496.7296, amount: 0 },
    { energyKwh: 0, amount: 0.12345 },
  ])('rejects illegal top-level period total %#', (totals) => {
    expect(() => scenarioFaultSchema.parse({ type: 'ILLEGAL_PERIOD_TOTALS', ...totals })).toThrow()
  })

  it.each(['-1', '4294967296', '1.0', '+1', ''])('rejects invalid scaled bucket value %s', (value) => {
    expect(() => scenarioFaultSchema.parse({
      type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 0, amount: 0,
      buckets: { flat: { energyTenThousandths: value, amountTenThousandths: '0' } },
    })).toThrow()
  })

  it.each(['1.0', 'x'])('returns a failed safeParse for malformed bucket value %s', (value) => {
    const parse = () => scenarioFaultSchema.safeParse({
      type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 0, amount: 0,
      buckets: { flat: { energyTenThousandths: value, amountTenThousandths: '0' } },
    })
    expect(parse).not.toThrow()
    expect(parse().success).toBe(false)
  })

  it.each([
    'offline', 'unplugged', 'no-billing-model', 'already-charging',
    'bms-not-ready', 'battery-reversed', 'contactor', 'insulation', 'other',
  ])('rejects unsupported charging abort reason %s', (reason) => {
    expect(scenarioFaultSchema.safeParse({ type: 'CHARGING_ABORT', reason }).success).toBe(false)
  })

  it.each([
    { type: 'EMERGENCY_STOP', extra: true },
    { type: 'START_FAILURE', timing: 'IMMEDIATE', extra: true },
    {
      type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 0, amount: 0,
      buckets: { peak: { energyTenThousandths: '0', amountTenThousandths: '0', extra: true } },
    },
  ])('rejects unknown fault keys', (fault) => {
    expect(() => scenarioFaultSchema.parse(fault)).toThrow()
  })

  it.each(validFaults)('rejects unknown keys for $type', (fault) => {
    expect(() => scenarioFaultSchema.parse({ ...fault, unexpected: true })).toThrow()
  })

  it('rejects invalid enumerated reasons and unknown bucket names', () => {
    expect(() => scenarioFaultSchema.parse({
      type: 'START_FAILURE', timing: 'IMMEDIATE', reason: 'invalid',
    })).toThrow()
    expect(() => scenarioFaultSchema.parse({
      type: 'CHARGING_ABORT', reason: 'invalid',
    })).toThrow()
    expect(() => scenarioFaultSchema.parse({
      type: 'ILLEGAL_PERIOD_TOTALS', energyKwh: 0, amount: 0,
      buckets: { shoulder: { energyTenThousandths: '0', amountTenThousandths: '0' } },
    })).toThrow()
  })
})

describe('scenarioScopeSchema', () => {
  it.each(['CURRENT_GUN', 'ALL_SAME_TYPE'] as const)('accepts %s', (kind) => {
    expect(scenarioScopeSchema.parse({ kind, target: dcTarget })).toEqual({ kind, target: dcTarget })
  })

  it.each([
    { kind: 'CURRENT_GUN', target: dcTarget, extra: true },
    { kind: 'CURRENT_GUN', target: { ...dcTarget, extra: true } },
    { kind: 'CURRENT_GUN', target: { ...dcTarget, pileType: 'HYBRID' } },
  ])('rejects invalid or unknown scope fields', (scope) => {
    expect(() => scenarioScopeSchema.parse(scope)).toThrow()
  })

  it.each(['CURRENT_GUN', 'ALL_SAME_TYPE'] as const)('rejects blank target IDs for %s without normalizing values', (kind) => {
    for (const target of [
      { ...dcTarget, pileId: '' },
      { ...dcTarget, pileId: '   ' },
      { ...dcTarget, gunId: '' },
      { ...dcTarget, gunId: '\t' },
    ]) expect(scenarioScopeSchema.safeParse({ kind, target }).success).toBe(false)

    const target = { ...dcTarget, pileId: ' dc-1 ', gunId: ' 01 ' }
    expect(scenarioScopeSchema.parse({ kind, target }).target).toEqual(target)
  })
})

describe('transportFaultSchema', () => {
  it.each(TRANSPORT_FAULT_TYPES)('accepts transport fault %s', (type) => {
    const fault = type === 'SPLIT_WRITE'
      ? { type, parts: 2 }
      : type === 'PLATFORM_RESPONSE_DELAY'
        ? { type, delayMs: 0 }
        : type === 'OMIT_FRAME'
          ? { type, role: 'ACTIVE', messageType: 0x03 }
        : { type }
    expect(transportFaultSchema.parse(fault)).toEqual(fault)
  })

  it('rejects non-transport scenario faults', () => {
    expect(transportFaultSchema.safeParse({ type: 'EMERGENCY_STOP' }).success).toBe(false)
  })
})

describe('injectFaultCommandSchema', () => {
  it('accepts DC-only BMS faults and abort reasons', () => {
    expect(injectFaultCommandSchema.parse({
      scope: { kind: 'CURRENT_GUN', target: dcTarget },
      fault: { type: 'BMS_TIMEOUT', durationMs: 0 },
    })).toBeDefined()
    expect(injectFaultCommandSchema.parse({
      scope: { kind: 'CURRENT_GUN', target: dcTarget },
      fault: { type: 'CHARGING_ABORT', reason: 'bms-status-timeout' },
    })).toBeDefined()
  })

  it.each(CHARGING_ABORT_REASONS)('accepts runtime-supported charging abort reason %s', (reason) => {
    expect(injectFaultCommandSchema.safeParse({
      scope: { kind: 'CURRENT_GUN', target: dcTarget },
      fault: { type: 'CHARGING_ABORT', reason },
    }).success).toBe(true)
  })

  it.each(BMS_START_FAILURE_REASONS)(
    'rejects BMS start failure %s for AC and accepts it for DC',
    (reason) => {
      const fault = { type: 'START_FAILURE' as const, timing: 'IMMEDIATE' as const, reason }
      expect(injectFaultCommandSchema.safeParse({
        scope: { kind: 'CURRENT_GUN', target: acTarget }, fault,
      }).success).toBe(false)
      expect(injectFaultCommandSchema.safeParse({
        scope: { kind: 'CURRENT_GUN', target: dcTarget }, fault,
      }).success).toBe(true)
    },
  )

  it.each([
    { type: 'BMS_TIMEOUT', durationMs: 0 },
    { type: 'CHARGING_ABORT', reason: 'bms-information-timeout' },
  ])('rejects AC target with DC-only fault $type', (fault) => {
    expect(() => injectFaultCommandSchema.parse({
      scope: { kind: 'CURRENT_GUN', target: acTarget }, fault,
    })).toThrow()
  })

  it('rejects unknown command keys and returns owned parsed data', () => {
    expect(() => injectFaultCommandSchema.parse({
      scope: { kind: 'CURRENT_GUN', target: dcTarget },
      fault: { type: 'EMERGENCY_STOP' },
      extra: true,
    })).toThrow()

    const input = {
      scope: { kind: 'CURRENT_GUN' as const, target: { ...dcTarget } },
      fault: {
        type: 'ILLEGAL_PERIOD_TOTALS' as const,
        energyKwh: 1,
        amount: 2,
        buckets: { sharp: { energyTenThousandths: '3', amountTenThousandths: '4' } },
      },
    }
    const parsed = injectFaultCommandSchema.parse(input)
    input.scope.target.pileId = 'mutated'
    input.fault.buckets.sharp.energyTenThousandths = '99'
    expect(parsed.scope.target.pileId).toBe('dc-1')
    expect(parsed.fault).toMatchObject({
      buckets: { sharp: { energyTenThousandths: '3' } },
    })
    expect(parsed.scope).not.toBe(input.scope)
    expect(parsed.fault).not.toBe(input.fault)
  })
})
