import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { ExportService } from '../../../src/main/persistence/export-service'
import { sensitiveRangesForFrame, SessionLog } from '../../../src/main/persistence/session-log'

const temporaryRoot = () => mkdtemp(path.join(tmpdir(), 'ykc-export-'))

describe('ExportService', () => {
  it.each([true, false])('exports the four-file bundle with redactSensitive=%s', async (redactSensitive) => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    await log.appendBusinessEvent({ timestamp: 1, kind: 'auth', card: '1234567890', vin: 'LTESTVIN123456789' })
    const frameHex = `${'00'.repeat(16)}${'31'.repeat(8)}${'00'.repeat(16)}${'41'.repeat(17)}${'00'.repeat(3)}`
    await log.appendFrameEvent({
      timestamp: 2, pileId: 'p1', gunId: '01', direction: 'IN', sequence: 1, type: 0x31, parseResult: 'OK', crc: 'VALID',
      protocolFamily: 'V16', protocolVersion: 16,
      hex: frameHex,
      sensitiveRanges: [
        { offset: 16, length: 8, kind: 'CARD' },
        { offset: 40, length: 17, kind: 'VIN' },
      ],
    })
    const output = path.join(root, redactSensitive ? 'redacted' : 'plain')
    const service = new ExportService(log)
    await service.exportBundle({
      destination: output, redactSensitive,
      config: { schemaVersion: 1, card: '1234567890', vin: 'LTESTVIN123456789', discard: 'keep-me' },
      orders: [{ transactionId: 'tx1', card: '1234567890', vin: 'LTESTVIN123456789' }],
    })
    expect((await readdir(output)).sort()).toEqual(['config.json', 'events.csv', 'frames.txt', 'orders.json'])
    const combined = await Promise.all(['config.json', 'events.csv', 'orders.json'].map((file) => readFile(path.join(output, file), 'utf8')))
    if (redactSensitive) {
      expect(combined.join('\n')).not.toContain('1234567890')
      expect(combined.join('\n')).not.toContain('LTESTVIN123456789')
      expect(combined.join('\n')).toContain('******7890')
    } else {
      expect(combined.join('\n')).toContain('1234567890')
      expect(combined.join('\n')).toContain('LTESTVIN123456789')
    }
    expect(combined.join('\n')).toContain('keep-me')
    const frames = await readFile(path.join(output, 'frames.txt'), 'utf8')
    expect(frames).toContain('IN seq=1 type=0x31 parse=OK crc=VALID')
    expect(frames).toContain('protocol=V16 version=16')
    if (redactSensitive) {
      expect(frames).not.toContain('31'.repeat(8))
      expect(frames).not.toContain('41'.repeat(17))
    } else expect(frames).toContain(`hex=${frameHex}`)
    await log.close()
  })

  it('refuses a masked export when a known sensitive frame lacks structured ranges', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    await log.appendFrameEvent({
      timestamp: 2, pileId: 'p1', gunId: '01', direction: 'OUT', sequence: 1,
      type: 0x31, parseResult: 'OK', crc: 'VALID', hex: `68${'00'.repeat(60)}`,
    })
    await expect(new ExportService(log).exportBundle({
      destination: path.join(root, 'blocked'), redactSensitive: true, config: {}, orders: [],
    })).rejects.toThrow(/sensitive.*metadata/i)
    await log.close()
  })

  it('fails closed for an unknown malformed frame without proven sensitive metadata', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-export-unknown-frame-'))
    const log = await SessionLog.open({ dataRoot: root })
    await log.appendFrameEvent({
      timestamp: 1, pileId: '10000000000001', gunId: '02', direction: 'OUT',
      sequence: 7, type: null, parseResult: 'FRAME_ERROR', crc: 'INVALID',
      hex: `68043132333435363738${'00'.repeat(16)}`,
    })
    const service = new ExportService(log)
    await expect(service.exportBundle({
      destination: path.join(root, 'blocked-unknown'), redactSensitive: true,
      config: {}, orders: [],
    })).rejects.toThrow(/sensitive|malformed|metadata/i)
    await log.close()
  })

  it('fails closed for an unknown parsed frame instead of exporting its body unchanged', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-export-unknown-parsed-frame-'))
    const log = await SessionLog.open({ dataRoot: root })
    const sensitiveHex = '31323334353637383930'
    await log.appendFrameEvent({
      timestamp: 1, pileId: '10000000000001', gunId: '02', direction: 'OUT',
      sequence: 7, type: 0x99, parseResult: 'OK', crc: 'VALID',
      hex: `680499${sensitiveHex}${'00'.repeat(16)}`,
    })
    const destination = path.join(root, 'blocked-unknown-parsed')
    await expect(new ExportService(log).exportBundle({
      destination, redactSensitive: true, config: {}, orders: [],
    })).rejects.toThrow(/unknown|allowlist|sensitive/i)
    await expect(readFile(path.join(destination, 'frames.txt'), 'utf8')).rejects.toThrow()
    await log.close()
  })

  it.each([
    [0x41, 13, 24],
    [0x42, 14, 28],
  ])('masks the physical card in sensitive frame 0x%s', async (type, cardOffset, fullLength) => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    const bytes = Buffer.alloc(fullLength)
    bytes.fill(0x5a, cardOffset, cardOffset + 8)
    await log.appendFrameEvent({
      timestamp: 1, pileId: '10000000000001', gunId: '01', direction: 'OUT',
      sequence: 1, type, parseResult: 'OK', crc: 'VALID', hex: bytes.toString('hex'),
      sensitiveRanges: sensitiveRangesForFrame(type, bytes.toString('hex')),
    })
    const destination = path.join(root, `masked-${type}`)
    await new ExportService(log).exportBundle({ destination, redactSensitive: true, config: {}, orders: [] })
    expect(await readFile(path.join(destination, 'frames.txt'), 'utf8')).not.toContain('5a'.repeat(8))
    await log.close()
  })

  it('rejects a truncated sensitive frame even when every fully present range is recorded', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    const bytes = Buffer.alloc(50)
    bytes.fill(0x31, 16, 24)
    bytes.fill(0x41, 40, 50)
    await log.appendFrameEvent({
      timestamp: 1, pileId: '10000000000001', gunId: '01', direction: 'OUT',
      sequence: 1, type: 0x31, parseResult: 'OK', crc: 'VALID', hex: bytes.toString('hex'),
      sensitiveRanges: [{ offset: 16, length: 8, kind: 'CARD' }],
    })
    await expect(new ExportService(log).exportBundle({
      destination: path.join(root, 'blocked-truncated'), redactSensitive: true, config: {}, orders: [],
    })).rejects.toThrow(/length|truncated|complete|sensitive/i)
    await log.close()
  })
})
