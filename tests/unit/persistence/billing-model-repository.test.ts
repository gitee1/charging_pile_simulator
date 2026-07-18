import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'

import { BillingModelRepository } from '../../../src/main/persistence/billing-model-repository'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true }))))
const root = async () => { const value = await mkdtemp(path.join(tmpdir(), 'ykc-billing-repo-')); roots.push(value); return value }
const preset = (id: string) => ({ id, name: `preset-${id}`, model: { modelCode: '0001', sharpElectricityRate: '1', sharpServiceRate: '2', peakElectricityRate: '3', peakServiceRate: '4', flatElectricityRate: '5', flatServiceRate: '6', valleyElectricityRate: '7', valleyServiceRate: '8', lossPercent: 0, periods: Array(48).fill(0) } })

describe('BillingModelRepository', () => {
  it('provides persistent strict CRUD and atomic replacement', async () => {
    const dataRoot = await root()
    const repository = new BillingModelRepository({ dataRoot })
    await repository.create(preset('one'))
    await repository.update('one', { name: 'renamed' })
    expect((await new BillingModelRepository({ dataRoot }).get('one'))?.name).toBe('renamed')
    await expect(repository.create(preset('one'))).rejects.toThrow(/duplicate|重复/i)
    await expect(repository.replaceAll([preset('two'), preset('two')])).rejects.toThrow()
    expect((await repository.list()).map(({ id }) => id)).toEqual(['one'])
    expect(await repository.delete('one')).toBe(true)
  })
})
