import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { _electron as electron, test as base, expect, type ElectronApplication, type Page } from '@playwright/test'
import { FakePlatform } from '../../integration/fake-platform'

export interface PlatformFixture { readonly server: FakePlatform; readonly port: number }
type Fixtures = { electronApp: ElectronApplication; appPage: Page; dataRoot: string; platform: PlatformFixture; platformPort: number }

export function launchElectron(dataRoot: string): Promise<ElectronApplication> {
  const environment = { ...process.env }
  delete environment.ELECTRON_RUN_AS_NODE
  return electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${dataRoot}`],
    env: { ...environment, NODE_ENV: 'test' },
    timeout: 30_000,
  })
}

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  dataRoot: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'ykc-electron-e2e-'))
    try { await use(root) } finally { await rm(root, { recursive: true, force: true }) }
  },
  // eslint-disable-next-line no-empty-pattern
  platform: async ({}, use) => {
    const server = new FakePlatform(); const port = await server.listen()
    try { await use({ server, port }) } finally { await server.close() }
  },
  platformPort: async ({ platform }, use) => use(platform.port),
  electronApp: async ({ dataRoot }, use) => {
    const application = await launchElectron(dataRoot)
    try { await use(application) } finally { await application.close() }
  },
  appPage: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await use(page)
  },
})

export { expect }
