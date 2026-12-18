import { test, expect } from './fixtures/electron-app'

const viewports = [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }, { width: 960, height: 640 }]
const views = [
  { route: 'workbench', marker: 'workbench' }, { route: 'piles', marker: 'pile-config' },
  { route: 'scenarios', marker: 'scenario' }, { route: 'billing', marker: 'billing' },
  { route: 'platform', marker: 'platform' }, { route: 'orders', marker: 'orders' },
  { route: 'protocol', marker: 'protocol' }, { route: 'help', marker: 'help' },
] as const

const visualPile = (port: number) => ({
  pileCode: '10000000000999', pileType: 'AC' as const, ratedPowerKw: '7.000', gunCount: 2,
  protocolVersion: 16, programVersion: 'V1.0', networkType: 'SIM', simNumber: '', carrier: 'OTHER',
  host: '127.0.0.1', port, loginTimeout: 10, authTimeout: 30, heartbeatInterval: 10,
  idleRealtimeInterval: 300, chargingRealtimeInterval: 15, bmsInterval: 15, reconnectDelays: [1, 2, 5, 10, 30],
  disconnectPolicy: 'CONTINUE_LOCAL_CHARGING', unpluggedStartPolicy: 'V16_WAIT_60_SECONDS',
  billRetryPolicy: 'THIRTY_SECOND_THREE_RETRIES', defaultScenarioId: 'normal',
})

async function assertNoControlIntersections(
  page: import('@playwright/test').Page,
  context: string,
  scope: import('@playwright/test').Locator = page.locator('body'),
): Promise<void> {
  const collisions = await scope.evaluate((root) => {
    const selector = 'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]'
    const candidates = [...root.querySelectorAll<HTMLElement>(selector)].map((element) =>
      element.closest<HTMLElement>('.el-input-number,.el-select,.el-input') ?? element,
    )
    const visibleRect = (element: HTMLElement) => {
      const bounds = element.getBoundingClientRect()
      let left = Math.max(0, bounds.left); let right = Math.min(innerWidth, bounds.right)
      let top = Math.max(0, bounds.top); let bottom = Math.min(innerHeight, bounds.bottom)
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor)
        const clipX = style.overflowX !== 'visible'
        const clipY = style.overflowY !== 'visible'
        if (!clipX && !clipY) continue
        const clip = ancestor.getBoundingClientRect()
        if (clipX) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
        if (clipY) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
      }
      return { left, right, top, bottom, width: right - left, height: bottom - top }
    }
    const controls = [...new Set(candidates)].map((element) => ({ element, rect: visibleRect(element) })).filter(({ element, rect }) => {
      const style = getComputedStyle(element)
      return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0 && rect.width > 1 && rect.height > 1
    })
    const failures: string[] = []
    for (let left = 0; left < controls.length; left += 1) for (let right = left + 1; right < controls.length; right += 1) {
      const a = controls[left].rect; const b = controls[right].rect
      const width = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      const first = controls[left].element; const second = controls[right].element
      if (width > 3 && height > 3) failures.push(`${first.outerHTML.slice(0, 220)} parent=${first.parentElement?.className} <> ${second.outerHTML.slice(0, 220)} parent=${second.parentElement?.className} (${width}x${height})`)
    }
    return failures
  })
  expect(collisions, `${context}\n${collisions.join('\n')}`).toEqual([])
}

async function assertScreenshotIsNonBlank(page: import('@playwright/test').Page, screenshot: Buffer, context: string): Promise<void> {
  const pixels = await page.evaluate(async (dataUrl) => {
    const image = document.createElement('img')
    image.src = dataUrl
    await image.decode()
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64
    const drawing = canvas.getContext('2d', { willReadFrequently: true })
    if (!drawing) throw new Error('canvas context unavailable')
    drawing.drawImage(image, 0, 0, canvas.width, canvas.height)
    const data = drawing.getImageData(0, 0, canvas.width, canvas.height).data
    let minimum = 255; let maximum = 0; const colors = new Set<number>()
    for (let index = 0; index < data.length; index += 4) {
      const red = data[index]; const green = data[index + 1]; const blue = data[index + 2]
      const luminance = Math.round(red * 0.299 + green * 0.587 + blue * 0.114)
      minimum = Math.min(minimum, luminance); maximum = Math.max(maximum, luminance)
      colors.add((Math.round(red / 16) << 8) | (Math.round(green / 16) << 4) | Math.round(blue / 16))
    }
    return { luminanceRange: maximum - minimum, colorBuckets: colors.size }
  }, `data:image/png;base64,${screenshot.toString('base64')}`)
  expect(pixels.luminanceRange, `${context}: ${JSON.stringify(pixels)}`).toBeGreaterThan(20)
  expect(pixels.colorBuckets, `${context}: ${JSON.stringify(pixels)}`).toBeGreaterThan(20)
}

for (const viewport of viewports) {
  test(`keeps the complete desktop UI usable at ${viewport.width}x${viewport.height}`, async ({ appPage, platformPort }, testInfo) => {
    await appPage.setViewportSize(viewport)
    const seeded = await appPage.evaluate(async (config) => {
      const created = await window.ykc.pileCreate({ config })
      if (!created.ok) return { created }
      return { created, started: await window.ykc.batchStart({ pileIds: [config.pileCode] }) }
    }, visualPile(platformPort))
    expect(seeded.created.ok, JSON.stringify(seeded)).toBe(true)
    expect(seeded.started?.ok, JSON.stringify(seeded)).toBe(true)
    await appPage.reload()
    await appPage.waitForLoadState('domcontentloaded')
    let dockBox: { x: number; y: number; width: number; height: number } | undefined
    for (const view of views) {
      const route = `#/${view.route}`
      await appPage.evaluate((hash) => { location.hash = hash }, route)
      await appPage.waitForFunction((expected) => location.hash === expected, route)
      await expect(appPage.locator(`[data-view="${view.marker}"]`)).toBeVisible()
      const metrics = await appPage.evaluate(() => {
        const shell = document.querySelector<HTMLElement>('.shell')?.getBoundingClientRect()
        const bodyStyle = getComputedStyle(document.body)
        return {
          width: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
          viewportHeight: document.documentElement.clientHeight,
          shell: shell ? { x: shell.x, y: shell.y, right: shell.right, bottom: shell.bottom } : null,
          bodyOverflow: { x: bodyStyle.overflowX, y: bodyStyle.overflowY },
          text: document.body.innerText.trim().length,
        }
      })
      expect(metrics.text).toBeGreaterThan(20)
      expect(metrics.width).toBeLessThanOrEqual(metrics.viewport)
      expect(metrics.shell).toEqual({ x: 0, y: 0, right: metrics.viewport, bottom: metrics.viewportHeight })
      expect(metrics.bodyOverflow).toEqual({ x: 'hidden', y: 'hidden' })
      const currentDock = await appPage.locator('[data-slot="protocol-dock"]').boundingBox()
      expect(currentDock).not.toBeNull()
      expect(currentDock!.height).toBe(42)
      expect(Math.abs(currentDock!.y + currentDock!.height - viewport.height)).toBeLessThanOrEqual(1)
      if (dockBox) expect(currentDock).toEqual(dockBox)
      else dockBox = currentDock!
      const workspace = appPage.locator(`[data-view="${view.marker}"].workspace-page`)
      if (await workspace.count()) {
        const overflows = await workspace.evaluate((root) => {
          const layoutRegions = root.querySelectorAll<HTMLElement>('.workspace-page__scroll, .scenario-fields, .order-results, .order-panel')
          return [root.parentElement!, root, ...layoutRegions].filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.className)
        })
        expect(overflows, `${view.route} horizontal overflow at ${viewport.width}px`).toEqual([])
      }
      await assertNoControlIntersections(appPage, `${view.route} ${viewport.width}x${viewport.height}`)
      const screenshot = await appPage.screenshot({ path: testInfo.outputPath(`${view.route}-${viewport.width}x${viewport.height}.png`), fullPage: false })
      expect(screenshot.byteLength).toBeGreaterThan(10_000)
      await assertScreenshotIsNonBlank(appPage, screenshot, `${view.route} ${viewport.width}x${viewport.height}`)
      if (view.route === 'help') {
        await expect(appPage.locator('[data-slot="right-inspector"]')).toBeHidden()
        if (viewport.width === 960) {
          await workspace.getByRole('searchbox', { name: '搜索操作手册' }).fill('vin 车架号')
          await expect(workspace.getByRole('heading', { name: 'VIN 启动充电' })).toBeVisible()
          const workbench = workspace.getByRole('link', { name: '前往工作台' })
          await workbench.scrollIntoViewIfNeeded()
          await expect(workbench).toBeInViewport({ ratio: 1 })
        }
      }
      if (viewport.width === 960 && view.route === 'piles') {
        const lastInput = workspace.locator('[data-field="defaultScenarioId"] input')
        await lastInput.scrollIntoViewIfNeeded()
        await expect(lastInput).toBeInViewport({ ratio: 1 })
        await expect(workspace.getByRole('button', { name: '保存配置' })).toBeInViewport({ ratio: 1 })
      }
      if (viewport.width === 960 && view.route === 'scenarios') {
        const bms = workspace.getByRole('heading', { name: 'BMS 参数' })
        await bms.scrollIntoViewIfNeeded()
        await expect(bms).toBeInViewport({ ratio: 1 })
        await expect(workspace.getByRole('button', { name: '应用场景' })).toBeInViewport({ ratio: 1 })
      }
      if (viewport.width === 960 && view.route === 'billing') {
        const slots = workspace.locator('[data-period-slot]')
        await expect(slots).toHaveCount(48)
        await expect(slots.last()).toHaveAttribute('data-period', '2')
        await slots.last().click()
        await expect(slots.last()).toHaveAttribute('data-period', '3')
        await expect(workspace.getByRole('button', { name: '保存', exact: true })).toBeInViewport({ ratio: 1 })
      }
    }

    await appPage.evaluate(() => { location.hash = '#/workbench' })
    await expect(appPage.locator('[data-view="workbench"]')).toBeVisible()
    const selectedPile = appPage.locator('.pile-main').filter({ hasText: '10000000000999' })
    await expect(selectedPile).toBeVisible()
    await selectedPile.click()
    await expect(appPage.locator('[data-testid="gun-grid"] .gun-panel')).toHaveCount(2)
    const tracks = await appPage.locator('.gun-panel').evaluateAll((panels) => panels.map((panel) =>
      [...panel.querySelectorAll<HTMLElement>('[data-metric]')].map((metric) => {
        const rect = metric.getBoundingClientRect(); return { x: Math.round(rect.x), width: Math.round(rect.width), height: Math.round(rect.height) }
      }),
    ))
    expect(tracks).toHaveLength(2)
    expect(tracks[0]).toEqual(tracks[1].map((track, index) => ({ ...track, x: tracks[0][index].x })))
    expect(new Set(tracks.flatMap((panel) => panel.slice(0, 3).map(({ width }) => width))).size).toBe(1)

    for (const drawer of [
      { button: '打开场景控制', label: '场景控制抽屉', artifact: 'scenario-drawer' },
      { button: '打开故障注入', label: '故障注入抽屉', artifact: 'fault-drawer' },
    ]) {
      await appPage.getByRole('button', { name: drawer.button }).first().click()
      const panel = appPage.getByRole('complementary', { name: drawer.label })
      await expect(panel).toBeVisible()
      const box = await panel.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.y).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width)
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - 42)
      await expect(panel.getByRole('button', { name: '关闭抽屉' })).toBeVisible()
      await assertNoControlIntersections(appPage, `${drawer.label} ${viewport.width}x${viewport.height}`, panel)
      const screenshot = await appPage.screenshot({ path: testInfo.outputPath(`${drawer.artifact}-${viewport.width}x${viewport.height}.png`), fullPage: false })
      await assertScreenshotIsNonBlank(appPage, screenshot, `${drawer.label} ${viewport.width}x${viewport.height}`)
      await panel.getByRole('button', { name: '关闭抽屉' }).click()
      await expect(panel).toBeHidden()
    }
  })
}

test('denies renderer navigation and new windows', async ({ appPage, electronApp }) => {
  const original = appPage.url()
  await appPage.evaluate(() => { window.open('https://example.com'); location.href = 'https://example.com' })
  await appPage.waitForTimeout(100)
  expect(appPage.url()).toBe(original)
  expect(electronApp.windows()).toHaveLength(1)
})
