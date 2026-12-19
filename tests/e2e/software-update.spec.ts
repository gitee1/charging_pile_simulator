import { expect, test } from './fixtures/electron-app'

test('shows the product name and software update entry without contacting GitHub in development', async ({ appPage }) => {
  await expect(appPage).toHaveTitle('充电桩模拟器')
  await expect(appPage.locator('.brand-mark')).toBeVisible()
  await expect(appPage.getByRole('heading', { name: '充电桩模拟器' })).toBeVisible()
  await appPage.getByRole('button', { name: /软件更新/ }).click()
  const dialog = appPage.getByRole('dialog', { name: '软件更新' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('当前版本不支持检查更新')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '检查更新', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(dialog).not.toBeVisible()
})
