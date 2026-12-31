import type { AddRequest, FoundVideo, Secrets } from '../../shared/types'
import { cleanTitle, runYtDlp, VideoError, type VideoSource, type VideoTools } from './ytdlp'

const MAX_LISTED = 50
const MAX_CHECKED = 6

/** A video address that a page asked for while it was open in a hidden window. */
export interface ScannedVideo {
  url: string
  referer?: string
  origin?: string
}

export interface PageScan {
  title: string
  userAgent: string
  cookieFile: string
  videos: ScannedVideo[]
}

export type Scan = (url: string, signal: AbortSignal) => Promise<PageScan>

interface Info {
  title?: string
  extractor?: string
  duration?: number
  is_live?: boolean
  url?: string
  webpage_url?: string
  formats?: { height?: number | null; vcodec?: string; url?: string; manifest_url?: string }[]
  entries?: (Info | null)[]
}

const isLink = (url: string | undefined): url is string => /^https?:/i.test(url ?? '')

function describe(info: Info, request: FoundVideo['request']): FoundVideo {
  const heights = (info.formats ?? []).filter((f) => f.height && f.vcodec !== 'none').map((f) => f.height!)
  return {
    title: info.title || 'Video',
    duration: info.duration ?? null,
    heights: [...new Set(heights)].sort((a, b) => b - a),
    live: !!info.is_live,
    request
  }
}

async function read(tools: VideoTools, source: VideoSource, signal: AbortSignal): Promise<Info> {
  const text = await runYtDlp(tools, source, ['--dump-single-json', '--flat-playlist', '--playlist-items', `1:${MAX_LISTED}`], { signal })
  const info = JSON.parse(text) as Info | null
  if (!info) throw new VideoError('No video was found on this page')
  return info
}

function list(info: Info, request: AddRequest): FoundVideo[] {
  const { url, referer, userAgent, secrets } = request
  const base = { url, referer, userAgent, secrets }
  if (!info.entries) return [describe({ ...info, title: cleanTitle(info.title, info.extractor) }, { ...base, video: {} })]
  const found = info.entries.flatMap((entry, i) => {
    if (!entry) return []
    // Entries without details are links to pages of their own, sometimes on another site.
    const link = entry.webpage_url ?? entry.url
    if (!entry.formats && isLink(link)) {
      const own = new URL(link).origin === new URL(url).origin
      return [describe(entry, { url: link, referer: url, userAgent, secrets: own ? secrets : undefined, video: {} })]
    }
    return [describe(entry, { ...base, video: { index: i + 1 } })]
  })
  if (found.length === 1) found[0].title = cleanTitle(found[0].title, info.extractor)
  return found
}

type Resolve = (url: string) => Promise<string | null>

/** Finds the videos behind a link: first by reading the page, then by opening it unseen and pressing play. */
export async function findVideos(tools: VideoTools, request: AddRequest, proxyFor: Resolve, scan: Scan | undefined, signal: AbortSignal): Promise<FoundVideo[]> {
  const { url, referer, userAgent, secrets } = request
  let problem: unknown
  try {
    const found = list(await read(tools, { url, referer, userAgent, secrets, proxy: await proxyFor(url) }, signal), request)
    if (found.length) return found
  } catch (error) {
    problem = error
    const youtube = /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(url).hostname)
    if (signal.aborted || youtube || (error as Error).message.includes('DRM')) throw error
  }
  if (scan) {
    const found = await scanPage(tools, url, proxyFor, scan, signal)
    if (found.length) return found
  }
  throw problem ?? new VideoError('No video was found on this page')
}

export async function scanPage(tools: VideoTools, page: string, proxyFor: Resolve, scan: Scan, signal: AbortSignal): Promise<FoundVideo[]> {
  const result = await scan(page, signal)
  const secrets: Secrets = { cookieFile: result.cookieFile }
  const checked = await Promise.all(
    result.videos.slice(0, MAX_CHECKED).map(async ({ url, referer, origin }) => {
      const source = { url, referer: referer ?? page, origin, userAgent: result.userAgent, secrets }
      try {
        const info = await read(tools, { ...source, proxy: await proxyFor(url) }, signal)
        if (info.entries) return null
        const { origin: _, ...request } = source
        const found = describe({ ...info, title: result.title || info.title }, { ...request, video: { page, origin } })
        return { found, parts: (info.formats ?? []).map((f) => f.url).filter((part) => part !== url) }
      } catch (error) {
        return error as Error
      }
    })
  )
  if (signal.aborted) throw new Error('Stopped')
  const good = checked.flatMap((c) => (c && !(c instanceof Error) ? [c] : []))
  const errors = checked.filter((c) => c instanceof Error)
  if (!good.length && errors.length) throw errors.find((e) => e.message.includes('DRM')) ?? errors[0]
  // A playlist for one quality belongs to the main playlist, so it is not another video.
  const parts = new Set(good.flatMap((g) => g.parts))
  const best = (video: FoundVideo): number => (video.duration ?? 0) * 10_000 + (video.heights[0] ?? 0)
  return good.map((g) => g.found).filter((f) => !parts.has(f.request.url)).sort((a, b) => best(b) - best(a))
}

/** Picks the new address of a video whose old one has expired, or undefined when in doubt. */
export function matchVideo(old: string, found: FoundVideo[]): FoundVideo | undefined {
  const path = (url: string): string => new URL(url).pathname
  const name = (url: string): string => path(url).split('/').at(-1)!
  const same = found.find((f) => path(f.request.url) === path(old))
  if (same) return same
  const alike = found.filter((f) => name(f.request.url) === name(old))
  return alike.length === 1 ? alike[0] : undefined
}
