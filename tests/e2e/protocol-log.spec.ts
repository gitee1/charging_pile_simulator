import path from 'node:path'

import { SessionLog } from '../../src/main/persistence/session-log'
import { test, expect } from './fixtures/electron-app'

const targetHex = `6831${'e9'.repeat(24)}`
const longHex = `6803${'a1'.repeat(180)}`

async function seedLogs(dataRoot: string) {
  const log = await SessionLog.open({ dataRoot: path.join(dataRoot, 'data') })
  const start = new Date().setHours(11, 30, 20, 0)
  const frame = {
    timestamp: start + 500, pileId: '10000000000999', gunId: '01', direction: 'IN',
    protocolFamily: 'V16', protocolVersion: 16, sequence: 1,
    type: 0x31, parseResult: 'OK', crc: 'VALID', hex: targetHex,
  } as const
  try {
    await log.appendFrameEvent(frame)
    await log.appendFrameEvent({ ...frame, timestamp: start + 910, sequence: 2, parseResult: 'FRAME_ERROR', crc: 'INVALID' })
    await log.appendFrameEvent({ ...frame, timestamp: start + 1000, sequence: 3, direction: 'OUT' })
    await log.appendFrameEvent({ ...frame, timestamp: start + 2000, sequence: 4, type: 0x03, hex: longHex })
  } finally {
    await log.close()
  }
}

test('searches protocol logs with Enter, dates and status, then resets the results', async ({ appPage, dataRoot }, testInfo) => {
  await seedLogs(dataRoot)
  await appPage.setViewportSize({ width: 1440, height: 900 })
  await appPage.getByRole('link', { name: '协议日志', exact: true }).click()

  const search = appPage.getByRole('search', { name: '搜索协议日志' })
  const results = appPage.getByRole('region', { name: '协议日志列表' })
  const rows = results.locator('[data-log-row]')
  const submit = search.getByRole('button', { name: '搜索', exact: true })
  const keyword = search.getByLabel('关键词')
  await expect(rows).toHaveCount(4)
  await expect(rows.first().locator('code')).toHaveCSS('font-size', '14px')
  await expect(rows.first().locator('code')).toHaveText(longHex)
  const formattedTime = await rows.last().locator('time').innerText()

  await search.getByLabel('帧类型').fill('0x31')
  await keyword.fill(' E9e9 ')
  await keyword.press('Enter')
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('0x31')

  await search.locator('[data-log-filter="error"] .el-select').click()
  await appPage.getByRole('option', { name: '仅正常', exact: true }).click()
  const from = search.getByLabel('开始时间')
  const to = search.getByLabel('结束时间')
  await from.fill(formattedTime)
  await from.press('Tab')
  await to.fill(formattedTime)
  await to.press('Tab')
  await submit.click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('IN')
  await expect(rows.first()).toContainText('OK · VALID')

  await keyword.fill('no such log')
  await submit.click()
  await expect(results.getByText('未找到符合条件的日志')).toBeVisible()
  await search.getByRole('button', { name: '重置' }).click()
  await expect(rows).toHaveCount(4)
  await expect(keyword).toHaveValue('')
  await expect(from).toHaveValue('')
  await expect(to).toHaveValue('')

  await appPage.mouse.move(5, 5)
  await appPage.screenshot({ path: testInfo.outputPath('protocol-log-desktop.png') })
  await appPage.setViewportSize({ width: 960, height: 640 })
  await expect(search.getByRole('button', { name: '重置' })).toBeInViewport()
  await expect(to).toBeInViewport()
  await expect(rows.first()).toBeInViewport()
  await expect.poll(() => results.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  await appPage.screenshot({ path: testInfo.outputPath('protocol-log-narrow.png') })
})
