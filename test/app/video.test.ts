import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { contentHash, startVideoSite, type VideoSite } from '../video-site'
import { launch, type TestApp } from './launch'

let site: VideoSite
let running: TestApp | null = null

beforeAll(async () => {
  site = await startVideoSite()
}, 60_000)
afterAll(() => site.close())
afterEach(async () => {
  await running?.app.close()
  running = null
  site.delay = 0
})

async function shot(name: string): Promise<void> {
  if (!process.env.SCREENSHOTS) return
  await mkdir(process.env.SCREENSHOTS, { recursive: true })
  await running!.page.screenshot({ path: join(process.env.SCREENSHOTS, `${name}.png`) })
}

it('downloads the video of a web page in the chosen quality', { timeout: 90_000 }, async () => {
  running = await launch()
  const { page, downloads } = running
  await page.getByRole('button', { name: 'Add download' }).click()
  const dialog = page.getByRole('dialog')
  await page.getByLabel('Links').fill(`${site.origin}/watch/stream`)
  await dialog.getByText('Looking for a video on this page').waitFor()
  expect(await dialog.getByRole('button', { name: 'Download', exact: true }).isDisabled()).toBe(true)
  await dialog.getByText('Ocean waves').waitFor()
  await shot('video-found')
  await page.getByLabel('Quality').selectOption('360p')
  site.delay = 300
  await dialog.getByRole('button', { name: 'Download', exact: true }).click()
  await page.getByRole('button', { name: 'Ocean waves.mp4', exact: true }).click()
  await page.getByRole('complementary').getByText('Up to 360p').waitFor()
  await page.getByRole('complementary').getByText(/of .* [KM]B/).waitFor()
  await shot('video-downloading')
  await page.getByRole('complementary').getByText('Complete').waitFor({ timeout: 40_000 })
  expect(await readdir(join(downloads, 'Video'))).toEqual(['Ocean waves.mp4'])
  expect(contentHash(join(downloads, 'Video', 'Ocean waves.mp4'))).toBeTruthy()
})

it('finds a video that the page only loads after a click on play', { timeout: 90_000 }, async () => {
  running = await launch({ theme: 'dark' })
  const { app, page, downloads } = running
  await page.getByRole('button', { name: 'Add download' }).click()
  await page.getByLabel('Links').fill(`${site.origin}/watch/script`)
  await page.getByRole('dialog').getByText('Mountain sunrise').waitFor({ timeout: 45_000 })
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  await page.getByRole('dialog').getByRole('button', { name: 'Download', exact: true }).click()
  await page.getByRole('button', { name: 'Mountain sunrise.mp4', exact: true }).click()
  await page.getByRole('complementary').getByText('Complete').waitFor({ timeout: 40_000 })
  expect(await readdir(join(downloads, 'Video'))).toEqual(['Mountain sunrise.mp4'])
})

it('lets me choose among several videos, or save the page', { timeout: 90_000 }, async () => {
  running = await launch({ theme: 'dark' })
  const { page, downloads } = running
  await page.getByRole('button', { name: 'Add download' }).click()
  const dialog = page.getByRole('dialog')
  await page.getByLabel('Links').fill(`${site.origin}/watch/two`)
  await dialog.getByText('2 videos found').waitFor()
  await dialog.getByRole('button', { name: 'Select all' }).click()
  await shot('video-several')
  await page.getByLabel('Quality').selectOption('Audio only (MP3)')
  await dialog.getByRole('button', { name: 'Download 2 videos' }).click()
  await expect.poll(async () => (await readdir(join(downloads, 'Music')).catch(() => [])).filter((f) => f.endsWith('.mp3')).length, { timeout: 40_000 }).toBe(2)

  await page.getByRole('button', { name: 'Add download' }).click()
  await page.getByLabel('Links').fill(`${site.origin}/watch/stream`)
  await dialog.getByRole('button', { name: 'Save the page itself' }).click()
  await dialog.getByRole('button', { name: 'Download', exact: true }).click()
  await page.getByRole('button', { name: 'stream.html', exact: true }).waitFor()
})
