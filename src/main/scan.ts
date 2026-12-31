import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { BrowserWindow, session } from 'electron'
import type { Settings } from '../shared/types'
import type { PageScan, ScannedVideo } from './engine/find'
import { cookieLines } from './engine/ytdlp'

const MAX_MS = 30_000
/** After the first video, time for the page to ask for its other videos. */
const SETTLE_MS = 4000
const PRESS_EVERY_MS = 3000

const MANIFEST_TYPES = /^(application\/(vnd\.apple\.mpegurl|x-mpegurl|dash\+xml)|audio\/(x-)?mpegurl)/i
const PIECE = /\.(ts|m4s|m4f|cmfv|cmfa|aac)$/i

/** Starts every player in one frame, or presses what looks like its play button. */
const PRESS_PLAY = `(() => {
  const videos = [...document.querySelectorAll('video')]
  for (const video of videos) { video.muted = true; video.play().catch(() => {}) }
  if (videos.some((video) => !video.paused)) return
  const names = '[class*="play" i], [id*="play" i], [aria-label*="play" i], [title*="play" i]'
  const button = [...document.querySelectorAll(names)].find((e) =>
    e.offsetWidth > 20 && !e.dataset.rivuletPressed && !e.closest('a[href^="http"]') &&
    (e.matches('button, [role=button]') || getComputedStyle(e).cursor === 'pointer'))
  if (button) { button.dataset.rivuletPressed = '1'; button.click() }
})()`

const TITLE = `document.querySelector('meta[property="og:title"]')?.content || document.title`

function isVideo(url: string, type: string, resource: string): boolean {
  if (!/^https?:/i.test(url)) return false
  const path = new URL(url).pathname
  if (MANIFEST_TYPES.test(type) || /\.(m3u8|mpd)$/i.test(path)) return true
  // Players that use scripts load small pieces, which their playlist covers.
  return resource === 'media' && /^video\//i.test(type) && !PIECE.test(path)
}

/**
 * Finds videos that a page only loads with scripts. The page gets a hidden, muted
 * window with an empty profile of its own, and no way to reach the app.
 */
export async function scanInWindow(page: string, signal: AbortSignal, settings: Settings): Promise<PageScan> {
  const profile = session.fromPartition(`scan-${randomUUID()}`)
  const userAgent = profile.getUserAgent().replace(/ (Electron|Rivulet|rivulet)\/\S+/g, '')
  profile.setUserAgent(userAgent)
  profile.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  profile.setPermissionCheckHandler(() => false)
  profile.on('will-download', (event) => event.preventDefault())
  const proxy = settings.proxyMode === 'manual' && settings.proxyUrl ? new URL(settings.proxyUrl) : null
  await profile.setProxy(
    proxy ? { mode: 'fixed_servers', proxyRules: `${proxy.protocol}//${proxy.host}` }
      : { mode: settings.proxyMode === 'system' ? 'system' : 'direct' }
  )

  const sent = new Map<number, Record<string, string>>()
  const videos = new Map<string, ScannedVideo>()
  profile.webRequest.onSendHeaders((details) => void sent.set(details.id, details.requestHeaders))
  profile.webRequest.onResponseStarted((details) => {
    const header = (list: Record<string, unknown> | undefined, name: string): string | undefined => {
      const value = Object.entries(list ?? {}).find(([key]) => key.toLowerCase() === name)?.[1]
      return value === undefined ? undefined : String(value)
    }
    const type = header(details.responseHeaders, 'content-type') ?? ''
    const request = sent.get(details.id)
    sent.delete(details.id)
    if (details.statusCode >= 400 || videos.has(details.url) || !isVideo(details.url, type, details.resourceType)) return
    videos.set(details.url, { url: details.url, referer: header(request, 'referer'), origin: header(request, 'origin') })
  })

  signal.throwIfAborted()
  const window = new BrowserWindow({
    show: false,
    width: 1366,
    height: 900,
    webPreferences: {
      session: profile, sandbox: true, disableDialogs: true, backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  try {
    const { webContents } = window
    webContents.setAudioMuted(true)
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    webContents.on('login', (event, _details, auth, answer) => {
      if (!auth.isProxy || !proxy?.username) return
      event.preventDefault()
      answer(decodeURIComponent(proxy.username), decodeURIComponent(proxy.password))
    })
    let failure: Error | null = null
    window.loadURL(page).catch((error: NodeJS.ErrnoException) => {
      // The page went on to another address by itself.
      if (error.code !== 'ERR_ABORTED') failure = error
    })
    const started = Date.now()
    let pressed = started - PRESS_EVERY_MS + 1500
    let found = 0
    while (Date.now() - started < MAX_MS && !(found && Date.now() - found > SETTLE_MS)) {
      await sleep(200, undefined, { signal })
      if (window.isDestroyed()) break
      if (failure && !videos.size) throw new Error('The page could not be opened')
      if (videos.size) found ||= Date.now()
      if (Date.now() - pressed < PRESS_EVERY_MS) continue
      pressed = Date.now()
      for (const frame of webContents.mainFrame.framesInSubtree) void frame.executeJavaScript(PRESS_PLAY, true).catch(() => {})
    }
    const title = window.isDestroyed()
      ? ''
      : await Promise.race([webContents.executeJavaScript(TITLE).catch(() => ''), sleep(2000, '')])
    const cookies = await profile.cookies.get({})
    return { title: String(title), userAgent, cookieFile: cookieLines(cookies), videos: [...videos.values()] }
  } finally {
    if (!window.isDestroyed()) window.destroy()
    void profile.clearStorageData()
  }
}
