import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { ExportService } from '../../../src/main/persistence/export-service'
import { SessionLog } from '../../../src/main/persistence/session-log'

const temporaryRoot = () => mkdtemp(path.join(tmpdir(), 'ykc-export-'))

describe('ExportService', () => {
  it.each([true, false])('exports the four-file bundle with redactSensitive=%s', async (redactSensitive) => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    await log.appendBusinessEvent({ timestamp: 1, kind: 'auth', card: '1234567890', vin: 'LTESTVIN123456789' })
    await log.appendFrameEvent({
      timestamp: 2, pileId: 'p1', gunId: '01', direction: 'IN', sequence: 1, type: 0x31, parseResult: 'OK', crc: 'VALID',
      hex: '6830313233343536373839aa',
      sensitiveRanges: [{ offset: 1, length: 10, kind: 'CARD' }],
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
    if (redactSensitive) {
      expect(frames).toContain('hex=68********************aa')
      expect(frames).not.toContain('30313233343536373839')
    } else expect(frames).toContain('hex=6830313233343536373839aa')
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
})
