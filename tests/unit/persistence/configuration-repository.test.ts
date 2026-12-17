import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, it } from 'vitest'

import { createDefaultPileConfig, type PileConfig } from '../../../src/core/domain/models'
import { MAX_CONFIGURED_PILES } from '../../../src/core/domain/pile-fields'
import { ConfigurationRepository } from '../../../src/main/persistence/configuration-repository'

const roots: string[] = []
const root = async () => { const value = await mkdtemp(path.join(tmpdir(), 'ykc-config-repo-')); roots.push(value); return value }
const pile = (pileCode: string) => ({ pileCode, ...createDefaultPileConfig('DC') })

afterEach(async () => Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true }))))

describe('ConfigurationRepository', () => {
  it('persists new and copied piles beyond ten and still rejects duplicates', async () => {
    const dataRoot = await root()
    const repository = new ConfigurationRepository({ dataRoot })
    const pileIds = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(14, '0'))
    await repository.replaceAll(pileIds.slice(0, 10).map(pile))
    await repository.create(pile(pileIds[10]))
    await repository.copy(pileIds[0], { pileCode: pileIds[11] })
    await expect(repository.create(pile(pileIds[11]))).rejects.toThrow(/duplicate|重复/i)
    expect((await new ConfigurationRepository({ dataRoot }).list()).map(({ pileCode }) => pileCode)).toEqual(pileIds)
  })

  it('loads the full configured capacity and rejects oversized mutations atomically', async () => {
    const dataRoot = await root()
    const repository = new ConfigurationRepository({ dataRoot })
    const configs = Array.from({ length: MAX_CONFIGURED_PILES }, (_, index) => pile(String(index + 1).padStart(14, '0')))
    const extra = pile(String(MAX_CONFIGURED_PILES + 1).padStart(14, '0'))
    const saved: readonly PileConfig[] = await repository.replaceAll(configs)

    await expect(repository.create(extra)).rejects.toMatchObject({ code: 'CAPACITY_EXCEEDED' })
    await expect(repository.copy(configs[0].pileCode, extra.pileCode)).rejects.toMatchObject({ code: 'CAPACITY_EXCEEDED' })
    await expect(repository.replaceAll([...configs, extra])).rejects.toThrow()
    expect(await new ConfigurationRepository({ dataRoot }).list()).toEqual(saved)
  })

  it('allows identity edits only while stopped but permits rated power updates while active', async () => {
    const dataRoot = await root()
    let stopped = false
    const repository = new ConfigurationRepository({ dataRoot, isStopped: () => stopped })
    await repository.create(pile('00000000000001'))
    await repository.update('00000000000001', { ratedPowerKw: '180.000' })
    await expect(repository.update('00000000000001', { pileCode: '00000000000002' })).rejects.toThrow(/stopped|停止/i)
    stopped = true
    await repository.update('00000000000001', { pileCode: '00000000000002' })
    const updated = await repository.get('00000000000002')
    expect(updated?.protocolFamily).toBe('V16')
    if (!updated || updated.protocolFamily !== 'V16') throw new Error('expected V1.6 pile')
    expect(updated.ratedPowerKw).toBe('180.000')
  })

  it('replaces imported piles atomically when validation fails', async () => {
    const repository = new ConfigurationRepository({ dataRoot: await root() })
    await repository.create(pile('00000000000001'))
    await expect(repository.replaceAll([pile('00000000000002'), pile('00000000000002')])).rejects.toThrow()
    expect((await repository.list()).map(({ pileCode }) => pileCode)).toEqual(['00000000000001'])
  })

  it('persists an explicit display order and rejects incomplete or duplicate orders', async () => {
    const dataRoot = await root()
    const repository = new ConfigurationRepository({ dataRoot })
    await repository.create(pile('00000000000001'))
    await repository.create(pile('00000000000002'))
    await repository.create(pile('00000000000003'))

    await repository.reorder(['00000000000003', '00000000000001', '00000000000002'])
    expect((await new ConfigurationRepository({ dataRoot }).list()).map(({ pileCode }) => pileCode)).toEqual([
      '00000000000003',
      '00000000000001',
      '00000000000002',
    ])
    await expect(repository.reorder(['00000000000001', '00000000000002'])).rejects.toThrow(/every configured pile/i)
    await expect(repository.reorder(['00000000000001', '00000000000001', '00000000000003'])).rejects.toThrow(/every configured pile/i)
    await expect(repository.reorder(['00000000000001', '00000000000002', '00000000000004'])).rejects.toThrow(/every configured pile/i)
  })
})
