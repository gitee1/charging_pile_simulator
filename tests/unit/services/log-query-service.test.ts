import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, it } from 'vitest'

import { SessionLog } from '../../../src/main/persistence/session-log'
import { LogQueryService } from '../../../src/main/services/log-query-service'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true }))))
const open = async (maxBytes = 300) => { const dataRoot = await mkdtemp(path.join(tmpdir(), 'ykc-log-query-')); roots.push(dataRoot); return { dataRoot, log: await SessionLog.open({ dataRoot, maxBytes, maxFiles: 20 }) } }

describe('LogQueryService', () => {
  it('filters across event/frame fields and pages newest-first with an opaque cursor', async () => {
    const { log } = await open()
    await log.appendFrameEvent({ timestamp: 100, pileId: '00000000000001', gunId: '01', direction: 'IN', sequence: 1, type: 0x31, parseResult: 'OK', crc: 'VALID', hex: '0102' })
    await log.appendBusinessEvent({ timestamp: 200, kind: 'runtime-error', pileId: '00000000000001', gunId: '01', detail: 'socket timeout', error: true })
    await log.appendFrameEvent({ timestamp: 300, pileId: '00000000000002', gunId: '02', direction: 'OUT', sequence: 2, type: 0x32, parseResult: 'FRAME_ERROR', crc: 'INVALID', hex: '0304' })
    const service = new LogQueryService(log)
    const first = await service.query({ pageSize: 1, pileId: '00000000000002', direction: 'out', error: true, from: 250, to: 350, keyword: '0304', type: 0x32 })
    expect(first.items).toHaveLength(1)
    expect(first.items[0]).toMatchObject({ timestamp: 300, pileId: '00000000000002' })
    const all = await service.query({ pageSize: 2 })
    expect(all.items.map(({ timestamp }) => timestamp)).toEqual([300, 200])
    expect(all.nextCursor).toBeTruthy()
    const second = await service.query({ pageSize: 2, cursor: all.nextCursor })
    expect(second.items.map(({ timestamp }) => timestamp)).toEqual([100])
    await log.close()
  })

  it('isolates malformed JSONL and reports rolled file count without loading later files', async () => {
    const { log } = await open(180)
    for (let index = 1; index <= 8; index += 1) await log.appendBusinessEvent({ timestamp: index, kind: 'event', detail: 'x'.repeat(70) })
    const files = await log.listFiles('events')
    await appendFile(path.join(path.dirname(log.currentFile('events')!), files.at(-1)!), '{bad json}\n{also bad}\n')
    let reads = 0
    const service = new LogQueryService(log, { onFileRead: () => { reads += 1 } })
    const page = await service.query({ pageSize: 1 })
    expect(page.rolledFileCount).toBeGreaterThan(1)
    expect(page.malformed).toHaveLength(2)
    expect(page.malformed.every(({ line }) => line > 0)).toBe(true)
    expect(new Set(page.malformed.map(({ line }) => line)).size).toBe(2)
    expect(reads).toBeLessThan(page.rolledFileCount)
    await log.close()
  })

  it('updates retention in range and reports next cleanup', async () => {
    const { log } = await open()
    const service = new LogQueryService(log)
    expect((await service.retentionStatus()).days).toBe(30)
    expect((await service.updateRetention(1)).days).toBe(1)
    await expect(service.updateRetention(366)).rejects.toThrow(/retention/i)
    expect((await service.retentionStatus()).nextCleanupAt).toBeGreaterThan(Date.now())
    await log.close()
  })

  it('defines newest-first by append order when record timestamps are non-monotonic', async () => {
    const { log } = await open()
    await log.appendBusinessEvent({ timestamp: 100, kind: 'event' })
    await log.appendBusinessEvent({ timestamp: 300, kind: 'event' })
    await log.appendBusinessEvent({ timestamp: 200, kind: 'event' })
    const result = await new LogQueryService(log).query({ pageSize: 3 })
    expect(result.items.map(({ timestamp }) => timestamp)).toEqual([200, 300, 100])
    await log.close()
  })

  it('uses one global append sequence across events and frames', async () => {
    const { log } = await open()
    await log.appendBusinessEvent({ timestamp: 300, kind: 'event' })
    await log.appendFrameEvent({ timestamp: 100, pileId: '00000000000001', gunId: '01', direction: 'IN', sequence: 1, type: 1, parseResult: 'OK', crc: 'VALID', hex: '01' })
    await log.appendBusinessEvent({ timestamp: 200, kind: 'event' })
    const result = await new LogQueryService(log).query({ pageSize: 3 })
    expect(result.items.map((item) => item.appendSequence)).toEqual([3, 2, 1])
    await log.close()
  })
})
