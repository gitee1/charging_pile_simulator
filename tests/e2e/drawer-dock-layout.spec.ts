import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { _electron as electron, expect, test } from '@playwright/test'
import { FakePlatform } from '../integration/fake-platform'

const viewports = [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }]
const pile = (port: number) => ({
  pileCode: '10000000000888', pileType: 'AC' as const, ratedPowerKw: '7.000', gunCount: 2,
  protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER',
  host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10,
  idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5, 10, 30],
  disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS',
  billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal',
})

// eslint-disable-next-line no-empty-pattern
test('keeps workbench drawers above the persistent protocol dock', async ({}, testInfo) => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'ykc-drawer-layout-'))
  const platform = new FakePlatform(); const port = await platform.listen()
  const environment = { ...process.env }
  delete environment.ELECTRON_RUN_AS_NODE
  const application = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${dataRoot}`],
    env: { ...environment, NODE_ENV: 'test' },
    timeout: 30_000,
  })
  try {
    const page = await application.firstWindow()
    const measurements: Array<{ viewport: string; drawer: string; drawerBottom: number; dockTop: number }> = []
    await page.waitForLoadState('domcontentloaded')
    const config = pile(port)
    const created = await page.evaluate(async (input) => window.ykc.pileCreate({ config: input }), config)
    expect(created.ok, JSON.stringify(created)).toBe(true)
    const started = await page.evaluate(async (pileId) => window.ykc.batchStart({ pileIds: [pileId] }), config.pileCode)
    expect(started.ok, JSON.stringify(started)).toBe(true)
    await page.reload()
    await page.waitForLoadState('domcontentloaded')

    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      await page.evaluate(() => { location.hash = '#/workbench' })
      await expect(page.locator('[data-view="workbench"]')).toBeVisible()
      await page.locator('.pile-main').filter({ hasText: config.pileCode }).click()
      await expect(page.locator('[data-testid="gun-grid"] .gun-panel')).toHaveCount(2)

      for (const drawer of [
        { button: '打开场景控制', label: '场景控制抽屉', action: '应用场景' },
        { button: '打开故障注入', label: '故障注入抽屉', action: '注入故障' },
      ]) {
        await page.getByRole('button', { name: drawer.button }).first().click()
        const panel = page.getByRole('complementary', { name: drawer.label })
        const dock = page.locator('[data-slot="protocol-dock"]')
        await expect(panel).toBeVisible()
        const panelBox = await panel.boundingBox(); const dockBox = await dock.boundingBox()
        expect(panelBox).not.toBeNull(); expect(dockBox).not.toBeNull()
        expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(dockBox!.y + 1)
        expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(viewport.width)
        measurements.push({
          viewport: `${viewport.width}x${viewport.height}`,
          drawer: drawer.label,
          drawerBottom: panelBox!.y + panelBox!.height,
          dockTop: dockBox!.y,
        })

        const action = panel.getByRole('button', { name: drawer.action })
        await expect(action).toBeInViewport({ ratio: 1 })
        await expect(panel.getByRole('button', { name: '关闭抽屉' })).toBeFocused()
        if (drawer.action === '注入故障' && viewport.width === 1280) {
          await panel.locator('[data-fault-type="ILLEGAL_PERIOD_TOTALS"]').click()
          const lastField = panel.locator('[data-period-bucket]').last()
          await lastField.scrollIntoViewIfNeeded()
          await expect(lastField).toBeInViewport({ ratio: 1 })
          expect(await panel.locator('.workspace-drawer-scroll').evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
          await expect(action).toBeInViewport({ ratio: 1 })
        }
        const overflow = await page.evaluate(() => {
          const shell = document.querySelector<HTMLElement>('.shell')!.getBoundingClientRect()
          const bodyStyle = getComputedStyle(document.body)
          return {
            horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            bodyOverflow: { x: bodyStyle.overflowX, y: bodyStyle.overflowY },
            scroll: { x: window.scrollX, y: window.scrollY },
            shellBottom: shell.bottom,
            viewportBottom: innerHeight,
          }
        })
        expect(overflow).toEqual({
          horizontal: 0,
          bodyOverflow: { x: 'hidden', y: 'hidden' },
          scroll: { x: 0, y: 0 },
          shellBottom: viewport.height,
          viewportBottom: viewport.height,
        })
        await page.mouse.move(120, 76)
        const screenshot = await page.screenshot({
          path: testInfo.outputPath(`${drawer.label}-${viewport.width}x${viewport.height}.png`),
          fullPage: false,
          animations: 'disabled',
        })
        expect(screenshot.byteLength).toBeGreaterThan(10_000)
        await page.keyboard.press('Escape')
        await expect(panel).toBeHidden()
        await expect(page.getByRole('button', { name: drawer.button }).first()).toBeFocused()
      }
    }
    console.log(JSON.stringify(measurements))
  } finally {
    await application.close()
    await platform.close()
    await rm(dataRoot, { recursive: true, force: true })
  }
})
