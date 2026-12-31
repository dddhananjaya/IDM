import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { ItemRecord, Secrets } from '../../shared/types'
import { finalPath, markFromInternet, partPath, type Runner } from './download'
import { FatalError, isFatal } from './errors'
import { sanitizeFilename } from './filename'
import { SegmentPlan } from './segments'
import { cleanTitle, runYtDlp, VideoError, type VideoTools } from './ytdlp'

const MAX_TITLE = 120
const VIDEO_EXTENSION = /\.(mp4|mkv|webm|mov|flv|m4a|mp3|opus|ogg)$/i
const PROGRESS = 'RV-PROGRESS '
const INFO = 'RV-INFO '
const LIVE = 'RV-LIVE '
const FILE = 'RV-FILE '

export interface VideoHooks {
  tools: VideoTools
  secrets(): Secrets | undefined
  resolveProxy(url: string): Promise<string | null>
  retries: number
  chooseName(record: ItemRecord, suggested: string): void
  finalName(record: ItemRecord): string
  /** Looks for a new address of a video that was found by opening its page. */
  refresh(record: ItemRecord, signal: AbortSignal): Promise<void>
}

/** Titles are not file names: "Mr. Bean" has no extension. */
export function videoName(title: string, extension: string): string {
  const base = title.replace(VIDEO_EXTENSION, '').replace(/[\\/]/g, ' ').slice(0, MAX_TITLE)
  return sanitizeFilename(`${base.trim() || 'Video'}${extension}`)
}

const MP4_CODECS = new Set(['h264', 'hevc', 'av1', 'aac', 'mp3', 'ac3', 'eac3'])

/** Streams often do not say what they contain, and yt-dlp then picks MKV. MP4 opens in more players. */
async function asMp4(ffmpeg: string, file: string, signal: AbortSignal): Promise<string> {
  if (extname(file) !== '.mkv') return file
  const run = promisify(execFile)
  const options = { windowsHide: true, signal }
  // Without an output, FFmpeg describes the file and then reports an error.
  const report: string = await run(ffmpeg, ['-hide_banner', '-i', file], options).then((r) => r.stderr, (error) => error.stderr ?? '')
  signal.throwIfAborted()
  const codecs = [...report.matchAll(/Stream #.*?: (?:Video|Audio): (\w+)/g)].map((match) => match[1])
  if (!codecs.length || !codecs.every((codec) => MP4_CODECS.has(codec))) return file
  const target = join(dirname(file), 'final.mp4')
  // Apple players know HEVC only by this tag.
  const tag = codecs.includes('hevc') ? ['-tag:v', 'hvc1'] : []
  try {
    await run(ffmpeg, ['-v', 'error', '-y', '-i', file, '-map', '0:v', '-map', '0:a?', '-c', 'copy', ...tag, '-movflags', '+faststart', target], options)
    return target
  } catch (error) {
    if (signal.aborted) throw error
    return file
  }
}

const parse = <T>(text: string): T | null => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

interface FormatInfo { format_id?: string; filesize?: number; filesize_approx?: number }
interface Progress { status?: string; downloaded_bytes?: number; total_bytes?: number; total_bytes_estimate?: number; speed?: number; fragment_count?: number }

/** Downloads a video with yt-dlp. A stopped download continues where it was, also after a restart of the app. */
export class VideoDownload implements Runner {
  speed = 0
  activeConnections = 0
  private controller = new AbortController()
  /** Ends the current attempt only, to start another with new options. */
  private attempt = new AbortController()
  private plan: SegmentPlan
  /** Video and sound usually come as two files. */
  private parts = new Map<string, { done: number; total: number }>()
  private work: string
  private rate = 0

  constructor(private record: ItemRecord, private hooks: VideoHooks) {
    this.plan = new SegmentPlan(structuredClone(record.segments))
    this.work = partPath(record)
  }

  get segments(): SegmentPlan {
    return this.plan
  }

  stop(): void {
    this.controller.abort()
    this.attempt.abort()
  }

  setConnections(): void {
    this.again()
  }

  /** Bytes per second; 0 is unlimited. yt-dlp cannot change it while running, so it starts again. */
  setRate(rate: number): void {
    if (rate === this.rate) return
    this.rate = rate
    this.again()
  }

  sample(): void {}

  async checkpoint(): Promise<void> {
    this.record.segments = structuredClone(this.plan.segments)
  }

  async run(): Promise<boolean> {
    const { record, hooks } = this
    const { signal } = this.controller
    let failures = 0
    let most = this.plan.received
    try {
      await this.prepareFolder()
      while (!signal.aborted) {
        this.attempt = new AbortController()
        record.status = 'connecting'
        try {
          const file = await this.fetch()
          record.status = 'finishing'
          await this.finish(await asMp4(hooks.tools.ffmpeg, file, signal))
          return true
        } catch (error) {
          if (signal.aborted) return false
          if (this.attempt.signal.aborted && !(error instanceof FatalError)) continue
          if (isFatal(error)) throw error
          if (this.plan.received > most) failures = 0
          most = Math.max(most, this.plan.received)
          if (++failures > hooks.retries) throw error
          await sleep(Math.min(30_000, 500 * 2 ** (failures - 1)), undefined, { signal }).catch(() => {})
          if (record.video?.page && !signal.aborted) await hooks.refresh(record, signal).catch(() => {})
        } finally {
          this.speed = 0
          this.activeConnections = 0
        }
      }
      return false
    } finally {
      await this.checkpoint()
    }
  }

  private again(): void {
    // Joining the parts at the end does not use the network, so let it finish.
    if (this.record.status !== 'finishing') this.attempt.abort()
  }

  private async prepareFolder(): Promise<void> {
    await mkdir(this.work, { recursive: true })
    for (const name of await readdir(this.work)) {
      if (!name.endsWith('.ytdl')) continue
      const note = parse<{ size?: number }>(await readFile(join(this.work, name), 'utf8'))
      if (typeof note?.size === 'number') continue
      // Written without the safe resume of video/plugins, so the file may have a gap.
      await rm(this.work, { recursive: true, force: true })
      await mkdir(this.work, { recursive: true })
      return
    }
  }

  private async fetch(): Promise<string> {
    const { record, hooks, rate } = this
    const { height, audioOnly, index, origin } = record.video!
    const limit = height ? `[height<=?${Math.round(height)}]` : ''
    const args = [
      // Among files of the same size, prefer the kinds that every player opens.
      '--format-sort', 'lang,quality,res,fps,hdr:12,vcodec:h264,acodec:aac',
      ...(audioOnly
        ? ['--format', 'ba/b', '--extract-audio', '--audio-format', 'mp3', '--audio-quality', '0']
        : ['--format', `bv*${limit}+ba/b${limit}`, '--merge-output-format', 'mp4/mkv']),
      '--playlist-items', String(index ?? 1),
      '--output', 'video.%(format_id)s.%(ext)s',
      '--concurrent-fragments', String(rate ? 1 : record.connections),
      '--abort-on-unavailable-fragments', '--fragment-retries', '5', '--retries', '5',
      '--continue', '--no-mtime', '--quiet', '--no-simulate', '--progress', '--newline', '--progress-delta', '0.25',
      '--progress-template', `download:${PROGRESS}%(info.format_id)j %(progress.{status,downloaded_bytes,total_bytes,total_bytes_estimate,speed,fragment_count})j`,
      '--print', `pre_process:${LIVE}%(is_live)j`,
      '--print', `before_dl:${INFO}[%(.{title,extractor,format_id,filesize,filesize_approx})j,%(requested_formats.:.{format_id,filesize,filesize_approx})j]`,
      '--print', `after_move:${FILE}%(filepath)j`
    ]
    if (rate) args.push('--limit-rate', String(Math.round(rate)))
    this.parts.clear()
    let file = ''
    let fatal: Error | null = null
    const onLine = (line: string): void => {
      if (line.startsWith(PROGRESS)) {
        const [, format, json] = /^("(?:[^"\\]|\\.)*"|\S+) (.*)$/.exec(line.slice(PROGRESS.length)) ?? []
        const progress = parse<Progress>(json ?? '')
        if (progress) this.onProgress(format, progress)
      } else if (line.startsWith(INFO)) {
        this.onInfo(line.slice(INFO.length))
      } else if (line.startsWith(LIVE)) {
        if (line.slice(LIVE.length) !== 'true') return
        fatal = new VideoError('This is a live stream. Download it after it has ended')
        this.attempt.abort()
      } else if (line.startsWith(FILE)) {
        file = parse<string>(line.slice(FILE.length)) ?? ''
      }
    }
    const { url, referer, userAgent } = record
    const source = { url, referer, userAgent, origin, secrets: hooks.secrets(), proxy: await hooks.resolveProxy(url) }
    try {
      await runYtDlp(hooks.tools, source, args, { signal: this.attempt.signal, cwd: this.work, onLine })
    } catch (error) {
      throw fatal ?? error
    }
    if (!file) throw new Error('The site did not deliver the video')
    return resolve(this.work, file)
  }

  private onInfo(text: string): void {
    const [whole, separate] = parse<[FormatInfo & { title?: string; extractor?: string }, FormatInfo[] | null]>(text.replace(/,NA\]$/, ',null]')) ?? []
    if (!whole) return
    for (const format of separate?.length ? separate : [whole]) {
      this.parts.set(JSON.stringify(format.format_id), { done: 0, total: format.filesize ?? format.filesize_approx ?? 0 })
    }
    // A download that is under way keeps its name.
    if (!this.plan.segments.length) {
      this.hooks.chooseName(this.record, videoName(cleanTitle(whole.title, whole.extractor), this.record.video!.audioOnly ? '.mp3' : '.mp4'))
    }
    this.record.resumable = true
    this.record.status = 'downloading'
  }

  private onProgress(format: string, progress: Progress): void {
    if (this.attempt.signal.aborted) return
    const part = this.parts.get(format) ?? { done: 0, total: 0 }
    this.parts.set(format, part)
    part.total = progress.total_bytes ?? progress.total_bytes_estimate ?? part.total
    part.done = progress.downloaded_bytes ?? (progress.status === 'finished' ? part.total : part.done)
    if (progress.status === 'finished') part.total = part.done
    this.speed = progress.status === 'downloading' ? (progress.speed ?? 0) : 0
    const active = progress.status === 'downloading'
    this.activeConnections = !active ? 0 : progress.fragment_count && !this.rate ? this.record.connections : 1

    const parts = [...this.parts.values()]
    const done = Math.round(parts.reduce((sum, p) => sum + p.done, 0))
    const known = parts.reduce((sum, p) => sum + p.total, 0)
    // The part of unknown size is the sound, which is small. Without room for it, the bar would fill too early.
    const total = Math.max(done, Math.round(known * (1 + 0.08 * parts.filter((p) => !p.total).length)))
    this.record.size = total || -1
    this.plan = new SegmentPlan([{ start: 0, end: total, pos: done }])
    // Everything has arrived; what remains is joining or converting it.
    this.record.status = parts.every((p) => p.total && p.done >= p.total) ? 'finishing' : 'downloading'
  }

  private async finish(file: string): Promise<void> {
    const { record } = this
    record.size = (await stat(file)).size
    record.filename = videoName(record.filename, extname(file))
    record.filename = this.hooks.finalName(record)
    await rename(file, finalPath(record))
    await markFromInternet(finalPath(record))
    await rm(this.work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
    this.plan = new SegmentPlan([{ start: 0, end: record.size, pos: record.size }])
  }
}
