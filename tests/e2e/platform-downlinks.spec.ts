import {
  createPileCode, MessageType, qrCodeResponseCodec, qrCodeSettingCodec, timeResponseCodec, timeSettingCodec,
} from '../../src/core/protocol/messages'
import { expect, test } from './fixtures/electron-app'

test('shows live YKC downlinks on the selected pile and keeps the local QR independent', async ({ appPage, platform }, testInfo) => {
  const pileCode = createPileCode('10000000000886')
  const localLink = 'https://local.example.test/02'
  const prefix = 'https://qr.example.test/?no='
  await appPage.setViewportSize({ width: 1440, height: 900 })
  const config = {
    pileCode, pileType: 'AC', ratedPowerKw: '7.000', gunCount: 2, protocolVersion: 16, programVersion: 'V1.0',
    networkType: 'SIM', simNumber: '', carrier: 'OTHER', host: '127.0.0.1', port: platform.port,
    loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10, idleRealtimeInterval: 300, chargingRealtimeInterval: 15,
    bmsInterval: 15, reconnectDelays: [1, 2, 5, 10, 30], disconnectPolicy: 'CONTINUE_LOCAL_CHARGING',
    unpluggedStartPolicy: 'V16_WAIT_60_SECONDS', billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal',
    gunQrCodeLinks: { '02': localLink },
  }
  const created = await appPage.evaluate(async (input) => window.ykc.pileCreate({ config: input }), config)
  expect(created.ok, JSON.stringify(created)).toBe(true)
  const started = await appPage.evaluate(async (pileId) => window.ykc.batchStart({ pileIds: [pileId] }), pileCode)
  expect(started.ok, JSON.stringify(started)).toBe(true)
  await platform.server.waitForType(0x05, undefined, 5_000)
  const socket = platform.server.socketForPile(pileCode)

  await appPage.reload()
  await appPage.locator('.pile-main').filter({ hasText: pileCode }).click()
  const downlinks = appPage.getByTestId('platform-downlinks')
  await expect(downlinks).toContainText('未收到对时')
  await expect(downlinks).toContainText('未收到平台二维码')

  const platformTime = new Date(Math.floor((Date.now() + 30_000) / 1000) * 1000)
  const timeLabel = `${platformTime.toLocaleDateString('sv-SE')} ${platformTime.toLocaleTimeString('en-GB')}`
  platform.server.send(socket, 51, MessageType.TIME_SETTING, timeSettingCodec.encode({ pileCode, time: platformTime }))
  platform.server.send(socket, 52, MessageType.QR_CODE_SETTING, qrCodeSettingCodec.encode({ pileCode, qrType: 1, prefix }))
  const timeAck = await platform.server.waitForType(MessageType.TIME_RESPONSE, (frame) => frame.sequence === 51, 5_000)
  const qrAck = await platform.server.waitForType(MessageType.QR_CODE_RESPONSE, (frame) => frame.sequence === 52, 5_000)
  expect(timeResponseCodec.decode(timeAck.body)).toEqual({ pileCode, time: platformTime })
  expect(qrCodeResponseCodec.decode(qrAck.body)).toEqual({ pileCode, result: 0 })

  await expect(downlinks).toContainText(timeLabel)
  await expect(downlinks).toContainText('相对本机 快')
  await expect(downlinks).toContainText('每枪独立')
  await expect(appPage.getByText('二维码下发 · 已生效', { exact: true })).toBeVisible()
  const qrButtons = appPage.getByRole('button', { name: '查看平台二维码' })
  await expect(qrButtons).toHaveCount(2)
  await appPage.screenshot({ path: testInfo.outputPath('platform-downlinks.png'), animations: 'disabled' })
  await qrButtons.nth(1).click()
  const dialog = appPage.getByRole('dialog', { name: '02 枪二维码' })
  await expect(dialog.getByRole('textbox', { name: '平台二维码链接' })).toHaveValue(`${prefix}${pileCode}02`)
  await expect(dialog.getByRole('textbox', { name: '平台二维码链接' })).toHaveAttribute('readonly', '')
  await expect(dialog.getByRole('img', { name: '二维码预览' })).toBeVisible()
  await expect(dialog.getByTestId('qr-code-save')).toHaveCount(0)
  await appPage.screenshot({ path: testInfo.outputPath('platform-qr.png'), animations: 'disabled' })

  await dialog.getByText('本地配置', { exact: true }).click()
  await expect(dialog.getByRole('textbox', { name: '二维码链接', exact: true })).toHaveValue(localLink)
  await expect(dialog).toContainText('本地链接仅作为备用')
  await dialog.getByRole('button', { name: '取消' }).click()

  const stopped = await appPage.evaluate(async (pileId) => window.ykc.batchStop({ pileIds: [pileId] }), pileCode)
  expect(stopped.ok, JSON.stringify(stopped)).toBe(true)
  await expect(downlinks).toContainText('未收到平台二维码')
  await expect(appPage.locator('.qr-code-button').nth(1)).toHaveText('本地二维码')
})
