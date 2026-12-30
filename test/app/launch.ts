import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { Settings } from '../../src/shared/types'

export interface TestApp {
  app: ElectronApplication
  page: Page
  downloads: string
  data: string
}

export async function launch(settings: Partial<Settings> = {}, root?: string): Promise<TestApp> {
  root ??= await mkdtemp(join(tmpdir(), 'rivulet-app-'))
  const downloads = join(root, 'files')
  const data = join(root, 'data')
  await mkdir(downloads, { recursive: true })
  await mkdir(data, { recursive: true })
  await writeFile(
    join(data, 'settings.json'),
    JSON.stringify({ downloadDirectory: downloads, proxyMode: 'none', closeToTray: false, notifications: false, ...settings })
  )
  // Root, as in containers, cannot use Chromium's sandbox.
  const flags = process.platform === 'linux' ? ['--no-sandbox'] : []
  // Playwright pretends a light theme unless told not to.
  const app = await _electron.launch({ colorScheme: null, args: ['.', `--user-data-dir=${data}`, ...flags] })
  const page = await app.firstWindow()
  await page.getByRole('button', { name: 'Add download' }).waitFor()
  return { app, page, downloads, data }
}
