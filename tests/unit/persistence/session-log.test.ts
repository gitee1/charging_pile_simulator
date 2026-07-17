import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { SessionLog } from '../../../src/main/persistence/session-log'

const temporaryRoot = () => mkdtemp(path.join(tmpdir(), 'ykc-session-log-'))

describe('SessionLog', () => {
  it('writes business and frame events into separate JSONL streams with diagnostic fields', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    await log.appendBusinessEvent({ timestamp: 1, kind: 'charging-started', pileId: 'p1', gunId: '01' })
    await log.appendFrameEvent({
      timestamp: 2, direction: 'OUT', sequence: 7, type: 0x12,
      parseResult: 'OK', crc: 'VALID', hex: '6804',
    })
    await log.close()

    const files = await readdir(path.join(root, 'logs'))
    const eventLine = JSON.parse(await readFile(path.join(root, 'logs', files.find((name) => name.startsWith('events-'))!), 'utf8'))
    const frameLine = JSON.parse(await readFile(path.join(root, 'logs', files.find((name) => name.startsWith('frames-'))!), 'utf8'))
    expect(eventLine).toMatchObject({ timestamp: 1, kind: 'charging-started', pileId: 'p1', gunId: '01' })
    expect(frameLine).toEqual({ timestamp: 2, direction: 'OUT', sequence: 7, type: 18, parseResult: 'OK', crc: 'VALID', hex: '6804' })
  })

  it('rolls before an append would exceed the configured size', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root, maxBytes: 180 })
    for (let index = 0; index < 8; index += 1) {
      await log.appendBusinessEvent({ timestamp: index, kind: 'tick', detail: 'x'.repeat(30) })
    }
    await log.close()
    const files = (await readdir(path.join(root, 'logs'))).filter((name) => name.startsWith('events-'))
    expect(files.length).toBeGreaterThan(1)
    for (const file of files) {
      const bytes = Buffer.byteLength(await readFile(path.join(root, 'logs', file), 'utf8'))
      expect(bytes).toBeLessThanOrEqual(180)
    }
  })
})
