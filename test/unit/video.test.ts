import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AddRequest, FoundVideo, ItemView, Settings, Status } from '../../src/shared/types'
import type { Scan } from '../../src/main/engine/find'
import { Manager } from '../../src/main/engine/manager'
import { defaultSettings } from '../../src/main/engine/settings'
import { JsonStore } from '../../src/main/engine/store'
import { videoName } from '../../src/main/engine/video'
import { cookieFile, explain } from '../../src/main/engine/ytdlp'
import { contentHash, FFMPEG, startVideoSite, type VideoSite } from '../video-site'

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 })

const root = join(import.meta.dirname, '../..')
let site: VideoSite
let directory: string
let managers: Manager[]

beforeAll(async () => {
  site = await startVideoSite()
})
afterAll(() => site.close())
beforeEach(async () => {
  Object.assign(site, { requests: [], allowed: Infinity, expired: 0, delay: 0 })
  directory = await mkdtemp(join(tmpdir(), 'rivulet-vidéo '))
  managers = []
})
afterEach(async () => {
  await Promise.all(managers.map((m) => m.close()))
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function create(settings: Partial<Settings> = {}, scan?: Scan): Promise<Manager> {
  const manager = new Manager({
    store: new JsonStore(join(directory, 'state', 'downloads.json')),
    settings: { ...defaultSettings(directory), useCategoryFolders: false, proxyMode: 'none', ...settings },
    videoTools: () => ({
      ytDlp: join(root, 'video/tools', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'),
      ffmpeg: FFMPEG,
      plugins: join(root, 'video/plugins'),
      folder: join(directory, 'state', 'video'),
      node: { path: process.execPath, env: {} }
    }),
    scan
  })
  managers.push(manager)
  await manager.start()
  return manager
}

const find = (manager: Manager, page: string, extra: Partial<AddRequest> = {}): Promise<FoundVideo[]> =>
  manager.findVideos({ url: `${site.origin}/watch/${page}`, ...extra }, AbortSignal.timeout(60_000))

const view = (manager: Manager, id: string): ItemView => manager.views().find((v) => v.id === id)!

async function reach(manager: Manager, id: string, status: Status): Promise<ItemView> {
  await vi.waitFor(() => {
    const item = view(manager, id)
    if (item.status === 'error' && status !== 'error') expect.fail(item.error)
    expect(item.status).toBe(status)
  }, { timeout: 60_000, interval: 20 })
  return view(manager, id)
}

const pieces = (): string[] => site.requests.map((r) => r.url!).filter((url) => url.endsWith('.ts')).map((url) => url.split('/').at(-1)!)

/** The same stream without any interruption. */
async function reference(): Promise<string> {
  const manager = await create()
  const id = await manager.add({ url: `${site.origin}/watch/stream`, filename: 'reference', video: {} })
  await reach(manager, id, 'completed')
  await manager.close()
  site.requests = []
  return contentHash(join(directory, 'reference.mp4'))
}

describe('finding', () => {
  it('reads the title, length and qualities of a stream', async () => {
    const [video, ...others] = await find(await create(), 'stream')
    expect(others).toEqual([])
    expect(video).toMatchObject({ title: 'Ocean waves', heights: [720, 360], live: false })
  })

  it('tells several videos on a page apart', async () => {
    const manager = await create()
    const found = await find(manager, 'two')
    expect(found).toHaveLength(2)
    const id = await manager.add({ ...found[1].request, filename: found[1].title })
    await reach(manager, id, 'completed')
    expect(contentHash(join(directory, view(manager, id).filename))).toBeTruthy()
    expect(site.requests.some((r) => r.url === '/files/small.mp4')).toBe(true)
  })

  it('says so when there is no video, and stops when asked', async () => {
    const manager = await create()
    await expect(find(manager, 'nothing')).rejects.toThrow('No video was found on this page')
    const stop = new AbortController()
    const search = manager.findVideos({ url: `${site.origin}/watch/stream` }, stop.signal)
    stop.abort()
    await expect(search).rejects.toThrow()
  })

  it('opens the page when reading it is not enough', async () => {
    const scan: Scan = async () => ({
      title: 'From the window', userAgent: 'Test', cookieFile: '',
      videos: ['master', 'high'].map((name) => ({ url: `${site.origin}/hls/900/${name}.m3u8` }))
    })
    const found = await find(await create({}, scan), 'script')
    // The playlist of one quality is part of the main one.
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ title: 'From the window', request: { video: { page: `${site.origin}/watch/script` } } })
  })
})

describe('downloading', () => {
  it('names a video after its title and leaves nothing else behind', async () => {
    const manager = await create()
    const id = await manager.add({ url: `${site.origin}/watch/plain`, video: {} })
    const item = await reach(manager, id, 'completed')
    expect(item.filename).toBe('Mr. Bean_ Holiday.mp4')
    expect(item.received).toBe((await readFile(join(directory, item.filename))).length)
    expect((await readdir(directory)).sort()).toEqual(['Mr. Bean_ Holiday.mp4', 'state'])
    expect(await readdir(join(directory, 'state/video/run'))).toEqual([])
  })

  it('takes the chosen quality, with sound', async () => {
    const manager = await create()
    const id = await manager.add({ url: `${site.origin}/watch/stream`, video: { height: 480 } })
    await reach(manager, id, 'completed')
    expect(pieces().filter((p) => p.startsWith('low'))).toHaveLength(12)
    expect(pieces().some((p) => p.startsWith('sound'))).toBe(true)
    expect(pieces().some((p) => p.startsWith('high'))).toBe(false)
  })

  it('saves only the sound as MP3', async () => {
    const manager = await create()
    const id = await manager.add({ url: `${site.origin}/watch/stream`, video: { audioOnly: true } })
    const item = await reach(manager, id, 'completed')
    expect(item).toMatchObject({ filename: 'Ocean waves.mp3', category: 'Music' })
    expect(pieces().every((p) => p.startsWith('sound'))).toBe(true)
  })

  it('continues after a pause and a restart of the app without a gap or repeat', async () => {
    const whole = await reference()
    site.delay = 400
    let manager = await create({ connections: 3 })
    const id = await manager.add({ url: `${site.origin}/watch/stream`, video: {} })
    await vi.waitFor(() => expect(pieces().length).toBeGreaterThan(5), { timeout: 30_000, interval: 10 })
    await manager.pause(id)
    expect(view(manager, id).status).toBe('paused')
    const before = pieces().length
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(pieces()).toHaveLength(before)
    await manager.close()

    manager = await create({ connections: 3 })
    expect(view(manager, id).received).toBeGreaterThan(0)
    manager.resume(id)
    const item = await reach(manager, id, 'completed')
    expect(pieces().filter((p) => p === 'high0.ts')).toHaveLength(1)
    expect(contentHash(join(directory, item.filename))).toBe(whole)
  })

  it('gets a new link when the old one expires', async () => {
    const whole = await reference()
    site.allowed = 7
    const manager = await create({ connections: 3 })
    const id = await manager.add({ url: `${site.origin}/watch/stream`, video: {} })
    const item = await reach(manager, id, 'completed')
    expect(site.expired).toBeGreaterThan(0)
    expect(contentHash(join(directory, item.filename))).toBe(whole)
  })

  it('starts over when the pieces were joined without the safe resume', async () => {
    const whole = await reference()
    site.delay = 300
    const manager = await create({ connections: 3 })
    const id = await manager.add({ url: `${site.origin}/watch/stream`, video: {} })
    await vi.waitFor(() => expect(pieces().length).toBeGreaterThan(5), { timeout: 30_000, interval: 10 })
    await manager.pause(id)
    const work = join(directory, (await readdir(directory)).find((name) => name.endsWith('.part'))!)
    const note = join(work, (await readdir(work)).find((name) => name.endsWith('.ytdl'))!)
    await writeFile(note, '{"downloader": {"current_fragment": {"index": 6}}}')
    site.delay = 0
    manager.resume(id)
    const item = await reach(manager, id, 'completed')
    expect(contentHash(join(directory, item.filename))).toBe(whole)
  })

  it('keeps to the speed limit, also when it changes on the way', async () => {
    const manager = await create()
    const id = await manager.add({ url: `${site.origin}/watch/plain`, speedLimit: 100 * 1024, video: {} })
    await vi.waitFor(() => expect(view(manager, id).received).toBeGreaterThan(50_000), { timeout: 30_000 })
    await vi.waitFor(() => expect(view(manager, id).speed).toBeGreaterThan(0), { timeout: 10_000 })
    expect(view(manager, id).speed).toBeLessThan(200 * 1024)
    await manager.patch(id, { speedLimit: 0 })
    const item = await reach(manager, id, 'completed')
    expect(contentHash(join(directory, item.filename))).toBeTruthy()
  })

  it('removes the pieces of an unfinished video', async () => {
    site.delay = 400
    const manager = await create()
    const id = await manager.add({ url: `${site.origin}/watch/stream`, video: {} })
    await vi.waitFor(() => expect(view(manager, id).received).toBeGreaterThan(0), { timeout: 30_000 })
    await manager.remove(id, false)
    expect(await readdir(directory)).toEqual(['state'])
  })

  it('sends cookies to their own site only', async () => {
    const manager = await create()
    const [video] = await find(manager, 'stream', { secrets: { cookies: 'session=abc; theme=dark' } })
    expect(site.requests.every((r) => r.headers.cookie?.includes('session=abc'))).toBe(true)
    expect(video.request.secrets).toEqual({ cookies: 'session=abc; theme=dark' })
    expect(cookieFile('https://a.test/x', 'session=a=b')).toContain('a.test\tFALSE\t/\tTRUE\t0\tsession\ta=b\n')
  })
})

describe('texts', () => {
  it('makes file names from titles', () => {
    expect(videoName('Mr. Bean', '.mp4')).toBe('Mr. Bean.mp4')
    expect(videoName('AC/DC live.mkv', '.webm')).toBe('AC DC live.webm')
    expect(videoName('', '.mp3')).toBe('Video.mp3')
    expect(videoName('x'.repeat(500), '.mp4').length).toBeLessThan(130)
  })

  it('explains what went wrong', () => {
    expect(explain('WARNING: x\nERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies').message).toMatch(/not a robot/)
    expect(explain('ERROR: [vimeo] 1: This video is DRM protected').message).toMatch(/copy-protected/)
    expect(explain('ERROR: [x] 1: Private video. Sign in if you have access').message).toMatch(/signed in/)
    expect(explain('ERROR: Unable to download webpage: HTTP Error 403: Forbidden').message).toBe('The site refused the video (error 403)')
  })
})
