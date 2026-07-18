import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'

import { ToolSettingsRepository } from '../../../src/main/persistence/tool-settings-repository'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true }))))

describe('ToolSettingsRepository', () => {
  it('persists clock and retention settings and rejects invalid ranges', async () => {
    const dataRoot = await mkdtemp(path.join(tmpdir(), 'ykc-tools-repo-')); roots.push(dataRoot)
    const repository = new ToolSettingsRepository({ dataRoot })
    expect(await repository.get()).toEqual({ testClockOffsetMs: 0, retentionDays: 30 })
    await repository.update({ testClockOffsetMs: 1234, retentionDays: 365 })
    expect(await new ToolSettingsRepository({ dataRoot }).get()).toEqual({ testClockOffsetMs: 1234, retentionDays: 365 })
    await expect(repository.update({ retentionDays: 0 })).rejects.toThrow(/retention/i)
    await expect(repository.update({ testClockOffsetMs: 31_536_000_001 })).rejects.toThrow(/offset/i)
    expect(await repository.get()).toEqual({ testClockOffsetMs: 1234, retentionDays: 365 })
  })
})
