import { dirname, join } from 'node:path'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { sha256, startServer, type TestServer } from '../server'
import { launch, type TestApp } from './launch'

const MB = 1024 * 1024
let server: TestServer
let running: TestApp | null = null

beforeEach(async () => {
  server = await startServer(24 * MB)
})

afterEach(async () => {
  await running?.app.close()
  running = null
  await server.close()
})

async function shot(name: string): Promise<void> {
  if (!process.env.SCREENSHOTS) return
  await mkdir(process.env.SCREENSHOTS, { recursive: true })
  await running!.page.screenshot({ path: join(process.env.SCREENSHOTS, `${name}.png`) })
}

async function add(link: string): Promise<void> {
  const { page } = running!
  await page.getByRole('button', { name: 'Add download' }).click()
  await page.getByLabel('Links').fill(link)
  await page.getByRole('dialog').getByRole('button', { name: /^Download/ }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
}

it('adds, pauses, survives a restart, and finishes a download', { timeout: 60_000 }, async () => {
  running = await launch()
  let { page } = running
  await shot('empty')
  await page.getByRole('button', { name: 'Add download' }).click()
  await page.getByLabel('Links').fill(`${server.origin}/ubuntu-26.04-desktop.iso`)
  await page.getByText('24.0 MB, can be paused and resumed').waitFor()
  await page.getByText('Advanced options').click()
  await shot('add')
  server.rate = MB / 2
  await page.getByRole('dialog').getByRole('button', { name: 'Download', exact: true }).click()
  await page.getByRole('button', { name: 'ubuntu-26.04-desktop.iso', exact: true }).click()
  await page.getByText(/^Connections \(8 open\)/).waitFor()
  await page.waitForTimeout(2500)
  await shot('downloading')
  await page.getByRole('complementary').getByRole('button', { name: 'Pause' }).click()
  await page.getByRole('complementary').getByText('Paused').waitFor()

  const root = dirname(running.downloads)
  await running.app.close()
  server.requests = []
  running = await launch({}, root)
  page = running.page
  await page.getByRole('button', { name: 'ubuntu-26.04-desktop.iso', exact: true }).click()
  server.rate = 0
  await page.getByRole('button', { name: 'Resume' }).click()
  await page.getByRole('complementary').getByText('Complete').waitFor()
  await shot('complete')
  expect(server.requests.slice(1).some((r) => r.headers.range?.startsWith('bytes=0-'))).toBe(false)
  const file = await readFile(join(running.downloads, 'Archives', 'ubuntu-26.04-desktop.iso'))
  expect(sha256(file)).toBe(sha256(server.data))
})

it('adds a numbered batch, changes settings and removes everything', { timeout: 60_000 }, async () => {
  server.rate = MB / 4
  running = await launch({ theme: 'dark', maxConcurrent: 2 })
  const { page } = running
  await add(`${server.origin}/lecture-[01-04].mp4\n${server.origin}/album.flac\n${server.origin}/report.pdf`)
  await page.getByRole('button', { name: 'lecture-01.mp4', exact: true }).click()
  expect(await page.getByRole('list', { name: 'Downloads' }).getByRole('listitem').count()).toBe(6)
  await page.waitForTimeout(2500)
  await shot('dark')

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('tab', { name: 'Transfers' }).click()
  await page.getByLabel('Total speed limit (KB/s)').fill('512')
  await page.getByLabel('Limit the total speed').check()
  await shot('settings')
  await page.getByRole('tab', { name: 'Browser' }).click()
  await shot('browser')
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: '512 KB/s' }).waitFor()

  await page.getByRole('main').click({ position: { x: 100, y: 500 } })
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
  await shot('remove')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel 6 downloads' }).click()
  await page.getByText('No downloads yet').waitFor()
})

it('explains a failure and recovers with a new link', { timeout: 60_000 }, async () => {
  server.intercept = (req, res) => {
    if (!req.url!.startsWith('/old')) return false
    res.writeHead(403).end()
    return true
  }
  running = await launch()
  const { page } = running
  await add(`${server.origin}/old/file.zip`)
  await page.getByRole('button', { name: 'file.zip', exact: true }).click()
  await page.getByRole('complementary').getByText(/link may have expired/).waitFor()
  await page.getByRole('button', { name: 'Replace link' }).click()
  await page.getByLabel(/New link/).fill(`${server.origin}/new/file.zip`)
  await page.getByRole('button', { name: 'Replace and resume' }).click()
  await page.getByRole('complementary').getByText('Complete').waitFor()
})

for (const theme of ['light', 'dark'] as const) {
  it(`keeps the strong buttons readable under the cursor in the ${theme} theme`, { timeout: 60_000 }, async () => {
    running = await launch({ theme })
    const button = running.page.getByRole('button', { name: 'Add download' })
    const background = () => button.evaluate((element) => getComputedStyle(element).backgroundColor)
    const normal = await background()
    await button.hover()
    expect(await button.evaluate((element) => element.matches(':hover'))).toBe(true)
    expect(await background()).toBe(normal)
    await shot(`hover-${theme}`)
  })
}

it('cancels a running download and deletes a finished one with its file', { timeout: 60_000 }, async () => {
  running = await launch()
  const { page, downloads } = running
  const files = async () => (await readdir(downloads, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => f.name)
  await add(`${server.origin}/done.zip`)
  await page.getByRole('button', { name: 'Delete done.zip' }).waitFor()
  server.rate = MB / 2
  await add(`${server.origin}/slow.zip`)
  await page.getByRole('button', { name: 'Pause slow.zip' }).waitFor()
  await expect.poll(async () => (await files()).length).toBe(2)
  await shot('rows')

  await page.getByRole('button', { name: 'Cancel slow.zip' }).click()
  await shot('cancel')
  await page.getByRole('button', { name: 'Cancel download' }).click()
  await page.getByRole('button', { name: 'Cancel slow.zip' }).waitFor({ state: 'detached' })
  await expect.poll(files).toEqual(['done.zip'])

  await page.getByRole('button', { name: 'Delete done.zip' }).click()
  await page.getByLabel(/Also delete the finished files/).check()
  await shot('delete')
  await page.getByRole('button', { name: 'Delete download' }).click()
  await page.getByText('No downloads yet').waitFor()
  await expect.poll(files).toEqual([])
})

it('shows the version, the company and where it was made', { timeout: 60_000 }, async () => {
  running = await launch()
  const { app, page } = running
  const version = JSON.parse(await readFile('package.json', 'utf8')).version
  const credit = page.locator('.credit')
  await credit.getByText(`Rivulet ${version}`).waitFor()
  await credit.getByText('Made in Sri Lanka').waitFor()
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => void ((globalThis as { opened?: string }).opened = url)
  })
  await credit.getByRole('button', { name: 'Luminara Technologies' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string }).opened)).toBe('https://luminaratech.net/')
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('tab', { name: 'About' }).click()
  await page.getByText(`Version ${version}`).waitFor()
  await shot('about')
})

it('keeps the toolbar clear of the window buttons in the smallest window', { timeout: 60_000 }, async () => {
  running = await launch({ speedLimitEnabled: true })
  const { app, page } = running
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 520))
  // Only Windows draws the buttons over the page, but every system can check the room for them.
  await page.locator('.app').evaluate((element) => element.classList.add('overlay'))
  await expect
    .poll(() => page.getByRole('button', { name: 'Settings' }).evaluate((element) => innerWidth - element.getBoundingClientRect().right))
    .toBeGreaterThanOrEqual(148)
  await shot('narrow')
})
