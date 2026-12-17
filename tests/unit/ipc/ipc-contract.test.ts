import { describe, expect, expectTypeOf, it } from 'vitest'

import {
  CONTRACT_VERSION,
  OPERATION_SCHEMAS,
  exportRequestSchema,
  approvedBundleExportRequestSchema,
  logQueryRequestSchema,
  parseRequest,
  serializeDto,
  errorResult,
  successResult,
  type JsonSafe,
  type JsonSafeOf,
  type OperationResult,
} from '../../../src/shared/ipc-contract'
import { IPC_CHANNELS, IPC_OPERATION_CHANNELS } from '../../../src/main/ipc/channels'

describe('typed IPC contract', () => {
  it('has one versioned channel and schema for every operation', () => {
    expect(CONTRACT_VERSION).toBe('v1')
    const operations = Object.keys(OPERATION_SCHEMAS).sort()
    expect(operations.length).toBeGreaterThan(40)
    expect(Object.keys(IPC_OPERATION_CHANNELS).sort()).toEqual(operations)
    expect(new Set(Object.values(IPC_OPERATION_CHANNELS)).size).toBe(operations.length)
    for (const channel of Object.values(IPC_CHANNELS)) expect(channel).toMatch(/^ykc:v1:[a-z][a-z0-9-]+$/)
  })

  it('keeps each operation schema independent and validates every row', () => {
    expect(OPERATION_SCHEMAS.approvedBundleExport).toBe(approvedBundleExportRequestSchema)
    for (const [operation, schema] of Object.entries(OPERATION_SCHEMAS)) {
      expect(schema.safeParse({ unknown: true }).success).toBe(false)
      expect(operation).toBeTruthy()
    }
  })

  it('rejects unknown keys, empty IDs, enum values and renderer paths', () => {
    expect(parseRequest('getSnapshot', { unexpected: true })).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } })
    expect(parseRequest('pileGet', { pileId: '' })).toMatchObject({ ok: false })
    expect(parseRequest('pileGet', { pileId: 'C:\\secret\\config.json' })).toMatchObject({ ok: false })
    expect(parseRequest('pileGet', { pileId: ' ' })).toMatchObject({ ok: false })
    expect(parseRequest('pileGet', { pileId: 'C:foo' })).toMatchObject({ ok: false })
    expect(parseRequest('pileGet', { pileId: '..' })).toMatchObject({ ok: false })
    expect(parseRequest('pileList', { pageSize: 0 })).toMatchObject({ ok: false })
    expect(parseRequest('pileList', { pageSize: 501 })).toMatchObject({ ok: false })
    expect(parseRequest('pileList', { pageSize: 10, direction: 'sideways' })).toMatchObject({ ok: false })
    expect(parseRequest('pileReorder', { pileIds: ['10000000000001', '20000000000002'] })).toMatchObject({ ok: true })
    expect(parseRequest('pileReorder', { pileIds: ['10000000000001', '10000000000001'] })).toMatchObject({ ok: false })
    expect(parseRequest('pileReorder', { pileIds: [] })).toMatchObject({ ok: false })
  })

  it('validates standard power gears on a single two-wheel port', () => {
    const target = { pileId: '1000000000000001', gunId: '03' }
    expect(parseRequest('setTwoWheelGear', { ...target, gear: 5 })).toMatchObject({ ok: true, value: { ...target, gear: 5 } })
    for (const gear of [undefined, 0, 6, 2.5, '3']) {
      expect(parseRequest('setTwoWheelGear', { ...target, gear })).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } })
    }
  })

  it('keeps import and export requests path-free', () => {
    expect(parseRequest('configurationImportJson', { kind: 'configuration', format: 'json', path: 'x.json' })).toMatchObject({ ok: false })
    expect(parseRequest('configurationImportJson', { kind: 'configuration', format: 'json' })).toMatchObject({ ok: true })
    expect(parseRequest('configurationImportJson', { kind: 'configuration', format: 'json', confirm: true })).toMatchObject({ ok: true, value: { confirm: true } })
    expect(parseRequest('configurationImportJson', { kind: 'configuration', format: 'csv' })).toMatchObject({ ok: false })
    expect(parseRequest('configurationImportCsv', { kind: 'configuration', format: 'csv' })).toMatchObject({ ok: true })
    expect(parseRequest('billingPresetImport', { kind: 'billing-presets', format: 'json' })).toMatchObject({ ok: true })
    expect(exportRequestSchema.safeParse({ kind: 'logs', redactSensitive: true }).success).toBe(true)
    expect(exportRequestSchema.safeParse({ kind: 'logs', redactSensitive: true, path: 'x' }).success).toBe(false)
    expect(approvedBundleExportRequestSchema.safeParse({ kind: 'approved-bundle', redactSensitive: true }).success).toBe(true)
  })

  it('rejects non-protocol pile and gun identifiers in every relevant operation', () => {
    const pileOps = ['pileCopy', 'pileUpdate', 'batchStart', 'batchStop', 'scenarioApply', 'effectiveBillingQuery', 'platformQuery', 'logQuery'] as const
    for (const operation of pileOps) {
      const input = operation === 'batchStart' || operation === 'batchStop' ? { pileIds: ['abc'] } : { pileId: 'abc' }
      expect(parseRequest(operation, input).ok, operation).toBe(false)
    }
    for (const operation of ['take', 'return', 'plug', 'unplug', 'startByCard', 'startByVin', 'localStart', 'localStop', 'emergencyStop', 'reset', 'deviceFault', 'clearFault', 'bmsReady', 'bmsAbnormal', 'nextStage', 'injectFault'] as const) {
      expect(parseRequest(operation, { pileId: '12345678901234', gunId: 'x', ...(operation === 'startByCard' ? { card: '1' } : {}), ...(operation === 'startByVin' ? { vin: '1' } : {}), ...(operation === 'deviceFault' ? { fault: 'module' } : {}), ...(operation === 'bmsAbnormal' ? { reason: 'bms-timeout' } : {}), ...(operation === 'injectFault' ? { fault: 'x' } : {}) }).ok, operation).toBe(false)
    }
  })

  it('serializes bigint, Date, Buffer and nested values into JSON-safe data', () => {
    const value = serializeDto({ count: 3n, at: new Date('2026-01-02T03:04:05.000Z'), bytes: Buffer.from('ab'), nested: [{ ok: true }] })
    expect(value).toEqual({ count: '3', at: '2026-01-02T03:04:05.000Z', bytes: '6162', nested: [{ ok: true }] })
    expect(() => serializeDto(new Map())).toThrow()
    expect(() => serializeDto({ value: undefined })).toThrow()
    expect(() => serializeDto({ value: Number.NaN })).toThrow()
    expect(() => serializeDto({ value: Number.POSITIVE_INFINITY })).toThrow()
    expect(() => serializeDto({ path: 'C:\\temp\\x' })).toThrow()
    expect(() => serializeDto({ path: '/tmp/config.json' })).toThrow()
    expect(() => serializeDto({ path: '../config.json' })).toThrow()
    expect(serializeDto({ label: '750V/16A直流场景' })).toEqual({ label: '750V/16A直流场景' })
    expect(() => serializeDto(new (class Socket {})())).toThrow()
    expect(serializeDto(new Uint8Array([0xab, 0x01]))).toBe('ab01')
    const badDetails: Record<string, unknown> = {}; badDetails.self = badDetails
    expect(() => errorResult('x', 'E', 'bad', badDetails)).not.toThrow()
    const self: Record<string, unknown> = {}; self.self = self
    const left: Record<string, unknown> = {}; const right: Record<string, unknown> = {}; left.right = right; right.left = left
    expect(() => serializeDto(self)).toThrow()
    expect(() => serializeDto(left)).toThrow()
    expect(() => serializeDto(new Date('invalid'))).toThrow()
    const sparse: string[] = []; sparse.length = 2
    expect(() => serializeDto(sparse)).toThrow()
    let deep: Record<string, unknown> = {}; const root = deep
    for (let i = 0; i < 200; i++) { deep.next = {}; deep = deep.next as Record<string, unknown> }
    expect(() => serializeDto(root)).toThrow()
    expect(() => JSON.stringify(value)).not.toThrow()
  })

  it('turns non-JSON-safe records into stable invalid request envelopes', () => {
    expect(parseRequest('pileCreate', { config: { x: Number.NaN } }).ok).toBe(false)
    expect(parseRequest('pileUpdate', { pileId: '12345678901234', config: { x: undefined } }).ok).toBe(false)
    expect(parseRequest('scenarioSave', { scenario: { x: new (class Scenario {})() } }).ok).toBe(false)
    expect(parseRequest('billingPresetCreate', { preset: { x: Number.POSITIVE_INFINITY } }).ok).toBe(false)
    const cycle: Record<string, unknown> = {}; cycle.self = cycle
    expect(parseRequest('injectFault', { pileId: '12345678901234', gunId: '01', fault: 'x', parameters: cycle }).ok).toBe(false)
  })

  it('uses bounded cursor paging and stable result envelopes', () => {
    expect(logQueryRequestSchema.safeParse({ pageSize: 1 }).success).toBe(true)
    expect(logQueryRequestSchema.safeParse({ pageSize: 500 }).success).toBe(true)
    expect(logQueryRequestSchema.safeParse({ pageSize: 501 }).success).toBe(false)
    expect(parseRequest('logQuery', { pageSize: 2 })).toMatchObject({ ok: true, value: { pageSize: 2 } })
  })

  it('preserves operation-specific JSON-safe response types', () => {
    const parsed = parseRequest('pileGet', { pileId: '12345678901234' })
    if (parsed.ok) {
      const pile: string = parsed.value.pileId
      expect(pile).toBe('12345678901234')
    }
    expectTypeOf<JsonSafeOf<unknown>>().toEqualTypeOf<JsonSafe>()
    expectTypeOf<JsonSafeOf<{ amount: bigint; at: Date; bytes: Buffer }>>().toEqualTypeOf<{ amount: string; at: string; bytes: string }>()
    const result = successResult('typed', { amount: 1n, at: new Date(), bytes: Buffer.from('x') })
    expectTypeOf(result).toEqualTypeOf<OperationResult<{ amount: string; at: string; bytes: string }>>()
  })
})
