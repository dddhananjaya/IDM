import { dirname, join } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'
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
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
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
