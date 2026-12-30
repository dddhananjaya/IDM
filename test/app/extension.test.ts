import { existsSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { expect, it, vi } from 'vitest'
import { INTEGRATION_PORT } from '../../src/shared/app'
import { sha256, startServer } from '../server'
import { launch } from './launch'

const browserPath = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium'

it.skipIf(!existsSync(browserPath))('hands a browser download to the app', { timeout: 60_000 }, async () => {
  const server = await startServer(3 * 1024 * 1024)
  server.intercept = (req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'session=abc' })
      res.end('<a href="/private.zip" download>get</a>')
      return true
    }
    // Only a request with the browser's cookie gets the file.
    if (req.headers.cookie !== 'session=abc') {
      res.writeHead(403).end()
      return true
    }
    res.setHeader('content-type', 'application/zip')
    return false
  }
  const { app, page, downloads, data } = await launch()
  const extension = join(data, 'extension')
  await vi.waitFor(() => readFile(join(extension, 'options.js')))
  const browser = await chromium.launchPersistentContext(await mkdtemp(join(tmpdir(), 'rivulet-chrome-')), {
    executablePath: browserPath,
    headless: false,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox', '--no-proxy-server']
  })
  try {
    const { code } = JSON.parse(await readFile(join(data, 'pairing.json'), 'utf8'))
    const worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent('serviceworker'))
    const options = await browser.newPage()
    await options.goto(`chrome-extension://${new URL(worker.url()).host}/options.html`)
    await options.getByLabel('Pairing code').fill('wrong')
    await options.getByRole('button').click()
    await options.getByText('the pairing code is wrong').waitFor()
    await options.getByLabel('Pairing code').fill(code)
    await options.getByRole('button').click()
    await options.getByText('Connected').waitFor()

    const web = await browser.newPage()
    await web.goto(`${server.origin}/page`)
    await web.getByText('get').click()
    await page.getByRole('dialog', { name: 'Add download' }).getByText('3.0 MB, can be paused').waitFor()
    await page.getByRole('dialog').getByRole('button', { name: 'Download', exact: true }).click()
    await page.getByText('Complete', { exact: true }).last().waitFor()
    await vi.waitFor(async () => {
      expect(sha256(await readFile(join(downloads, 'Archives', 'private.zip')))).toBe(sha256(server.data))
    }, 5000)

    // A website that knows the code still gets nothing.
    const response = await fetch(`http://127.0.0.1:${INTEGRATION_PORT}/ping`, {
      headers: { 'x-pairing-code': code, origin: 'https://evil.test' }
    })
    expect(response.status).toBe(401)
  } finally {
    await browser.close()
    await app.close()
    await server.close()
  }
})
