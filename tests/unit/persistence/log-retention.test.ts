import { mkdir, mkdtemp, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { SessionLog } from '../../../src/main/persistence/session-log'

const temporaryRoot = () => mkdtemp(path.join(tmpdir(), 'ykc-retention-'))

describe('session log retention', () => {
  it('validates 1..365 days, defaults to 30, and cleans on startup then at most daily', async () => {
    const root = await temporaryRoot()
    const logs = path.join(root, 'logs')
    await mkdir(logs, { recursive: true })
    const old = path.join(logs, 'events-old.jsonl')
    await writeFile(old, '{}\n')
    await utimes(old, new Date(0), new Date(0))
    let now = 40 * 86_400_000
    const log = await SessionLog.open({ dataRoot: root, now: () => now })
    expect(log.retentionDays).toBe(30)
    await expect(stat(old)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await log.cleanupIfDue()).toBe(false)
    now += 86_400_000
    expect(await log.cleanupIfDue()).toBe(true)
    await log.close()
    await expect(SessionLog.open({ dataRoot: root, retentionDays: 0 })).rejects.toThrow(/retention/i)
    await expect(SessionLog.open({ dataRoot: root, retentionDays: 366 })).rejects.toThrow(/retention/i)
  })

  it('retains at most ten files per stream without deleting open or export-leased files', async () => {
    const root = await temporaryRoot()
    const log = await SessionLog.open({ dataRoot: root, maxBytes: 90, maxFiles: 10, retentionDays: 1, now: () => 20 * 86_400_000 })
    for (let index = 0; index < 15; index += 1) {
      await log.appendBusinessEvent({ timestamp: index, kind: 'x', value: 'z'.repeat(20) })
    }
    const before = (await readdir(path.join(root, 'logs'))).filter((name) => name.startsWith('events-'))
    expect(before).toHaveLength(10)
    const current = log.currentFile('events')!
    const leased = before.find((name) => name !== path.basename(current))!
    const release = log.leaseFiles([leased])
    await utimes(path.join(root, 'logs', leased), new Date(0), new Date(0))
    await log.cleanupRetention()
    expect(await readdir(path.join(root, 'logs'))).toEqual(expect.arrayContaining([leased, path.basename(current)]))
    release()
    await log.cleanupRetention()
    expect(await readdir(path.join(root, 'logs'))).not.toContain(leased)
    await log.close()
  })

  it('deletes exactly the oldest stream file when the eleventh file is created', async () => {
    const root = await temporaryRoot()
    let now = 1_000
    const log = await SessionLog.open({ dataRoot: root, maxBytes: 80, now: () => now })
    for (let index = 0; index < 11; index += 1) {
      await log.appendBusinessEvent({ timestamp: index, kind: 'roll', detail: 'x'.repeat(20) })
      now += 1
    }
    await log.close()
    const files = (await readdir(path.join(root, 'logs'))).filter((name) => name.startsWith('events-')).sort()
    expect(files).toHaveLength(10)
    const timestamps = await Promise.all(files.map(async (file) =>
      JSON.parse(await readFile(path.join(root, 'logs', file), 'utf8')).timestamp as number))
    expect(timestamps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('runs daily cleanup on an idempotent cancellable lifecycle while protecting the current file', async () => {
    const root = await temporaryRoot()
    const scheduled: Array<{ callback: () => void; delay: number; handle: object }> = []
    const cleared: object[] = []
    const scheduler = {
      set(callback: () => void, delay: number) {
        const handle = {}
        scheduled.push({ callback, delay, handle })
        return handle
      },
      clear(handle: unknown) { cleared.push(handle as object) },
    }
    const log = await SessionLog.open({ dataRoot: root, retentionDays: 1, now: () => 20 * 86_400_000, scheduler })
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0].delay).toBe(86_400_000)
    log.startDailyCleanup()
    expect(scheduled).toHaveLength(1)
    await log.appendBusinessEvent({ timestamp: 1, kind: 'current' })
    const current = log.currentFile('events')!
    await utimes(current, new Date(0), new Date(0))
    scheduled[0].callback()
    await vi.waitFor(() => expect(scheduled).toHaveLength(2))
    expect(await stat(current)).toBeDefined()
    await log.close()
    expect(cleared).toContain(scheduled[1].handle)
  })
})
