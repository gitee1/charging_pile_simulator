import { mkdtemp, readFile, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { SessionLog } from '../../../src/main/persistence/session-log'

const temporaryRoot = () => mkdtemp(path.join(tmpdir(), 'ykc-session-log-'))

describe('SessionLog', () => {
  it('recovers compact and legacy append sequences across restart', async () => {
    const root = await temporaryRoot()
    let log = await SessionLog.open({ dataRoot: root })
    await log.appendBusinessEvent({ timestamp: 1, kind: 'one' })
    await log.appendFrameEvent({ timestamp: 2, pileId: 'p1', gunId: '01', direction: 'IN', sequence: 1, type: 1, parseResult: 'OK', crc: 'VALID', hex: '01' })
    await log.close()
    log = await SessionLog.open({ dataRoot: root })
    await log.appendBusinessEvent({ timestamp: 3, kind: 'three' })
    const records = await log.readLines('events')
    expect(records.at(-1)?.s).toBe(3)
    await log.close()
  })
  it('writes business and frame events into separate JSONL streams with diagnostic fields', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    await log.appendBusinessEvent({ timestamp: 1, kind: 'charging-started', pileId: 'p1', gunId: '01' })
    await log.appendFrameEvent({
      timestamp: 2, pileId: 'p1', gunId: '01', direction: 'OUT', sequence: 7, type: 0x12,
      protocolFamily: 'V16', protocolVersion: 16, parseResult: 'OK', crc: 'VALID', hex: '6804',
    })
    await log.close()

    const files = await readdir(path.join(root, 'logs'))
    const eventLine = JSON.parse(await readFile(path.join(root, 'logs', files.find((name) => name.startsWith('events-'))!), 'utf8'))
    const frameLine = JSON.parse(await readFile(path.join(root, 'logs', files.find((name) => name.startsWith('frames-'))!), 'utf8'))
    expect(eventLine).toMatchObject({ timestamp: 1, kind: 'charging-started', pileId: 'p1', gunId: '01' })
    expect(frameLine).toMatchObject({ timestamp: 2, pileId: 'p1', gunId: '01', direction: 'OUT', protocolFamily: 'V16', protocolVersion: 16, sequence: 7, type: 18, parseResult: 'OK', crc: 'VALID', hex: '6804' })
    expect(frameLine.s).toBe(2)
  })

  it('notifies append subscribers after persisted writes and isolates observer failures', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    const observed: unknown[] = []
    log.subscribeAppend((event) => observed.push(event))
    log.subscribeAppend(() => { throw new Error('observer failed') })

    await log.appendFrameEvent({
      timestamp: 2, pileId: 'p1', gunId: '01', direction: 'OUT', sequence: 7, type: 0x12,
      parseResult: 'OK', crc: 'VALID', hex: '6804',
    })

    expect(observed).toEqual([expect.objectContaining({
      stream: 'frames',
      entry: expect.objectContaining({ pileId: 'p1', gunId: '01', type: 0x12, s: 1 }),
    })])
    await log.close()
  })

  it('rejects invalid frame events at the append boundary', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    await expect(log.appendFrameEvent({
      timestamp: 1, direction: 'OUT', sequence: 70_000, type: 300,
      parseResult: 'OK', crc: 'VALID', hex: 'xyz',
    } as never)).rejects.toThrow(/frame log/i)
    await log.close()
  })

  it('rolls at the default 20 MiB boundary before cumulative JSONL exceeds 21 MiB', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root })
    const detail = 'x'.repeat(10_500_000)
    await log.appendBusinessEvent({ timestamp: 1, kind: 'large', detail })
    await log.appendBusinessEvent({ timestamp: 2, kind: 'large', detail })
    await log.close()
    const files = (await readdir(path.join(root, 'logs'))).filter((name) => name.startsWith('events-'))
    expect(files).toHaveLength(2)
    for (const file of files) {
      expect((await stat(path.join(root, 'logs', file))).size).toBeLessThanOrEqual(20 * 1024 * 1024)
    }
  })
})
