import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { sha256, startServer, type TestServer } from '../server'
import { launch, type TestApp } from './launch'

let server: TestServer
let running: TestApp | null = null

beforeEach(async () => {
  server = await startServer(4 * 1024 * 1024)
  server.intercept = (req, res) => {
    if (req.url !== '/update.json') return false
    res.end(JSON.stringify({ version: '99.0.0', file: 'Setup.exe', sha256: sha256(server.data), notes: 'Faster video downloads.\nFixes for the scheduler.' }))
    return true
  }
  process.env.RIVULET_UPDATE_URL = `${server.origin}/update.json`
})

afterEach(async () => {
  delete process.env.RIVULET_UPDATE_URL
  await running?.app.close()
  running = null
  await server.close()
})

async function shot(name: string): Promise<void> {
  if (!process.env.SCREENSHOTS) return
  await mkdir(process.env.SCREENSHOTS, { recursive: true })
  await running!.page.screenshot({ path: join(process.env.SCREENSHOTS, `${name}.png`) })
}

for (const theme of ['light', 'dark'] as const) {
  it(`offers a new version, and downloads it only when asked, in the ${theme} theme`, { timeout: 60_000 }, async () => {
    running = await launch({ theme })
    const { page } = running
    await page.getByText('Rivulet 99.0.0 is available').waitFor()
    await shot(`update-${theme}`)
    expect(server.requests.every((r) => r.url === '/update.json')).toBe(true)
    server.rate = 200 * 1024
    await page.getByRole('button', { name: 'Update now' }).click()
    await page.getByText(/Downloading Rivulet 99.0.0, [1-9]\d*%/).waitFor()
    await shot(`update-running-${theme}`)
    await page.getByRole('region', { name: 'Update' }).getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Later' }).click()
    await page.getByText('Rivulet 99.0.0 is available').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('tab', { name: 'About' }).click()
    await page.getByRole('button', { name: 'Update to 99.0.0' }).waitFor()
    await shot(`update-about-${theme}`)
  })
}

it('does not look by itself when that is turned off, but still on request', { timeout: 60_000 }, async () => {
  running = await launch({ checkForUpdates: false })
  const { page } = running
  await page.waitForTimeout(1500)
  expect(server.requests).toHaveLength(0)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('tab', { name: 'About' }).click()
  await page.getByRole('button', { name: 'Check for updates' }).click()
  await page.getByRole('button', { name: 'Update to 99.0.0' }).waitFor()
})
