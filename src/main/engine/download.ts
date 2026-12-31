import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setMaxListeners } from 'node:events'
import { createReadStream } from 'node:fs'
import { open as openFile, rename, rm, stat, statfs, writeFile, mkdir, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { ItemRecord, Segment } from '../../shared/types'
import { FatalError, HttpError, isFatal } from './errors'
import { discard, open, probe, type ProbeDetails, type RequestContext } from './http'
import { RateLimiter } from './limiter'
import { SegmentPlan } from './segments'

/** Stands in for the end of a file whose size the server does not report. */
const UNKNOWN_END = Number.MAX_SAFE_INTEGER
const PROGRESS_SPEED_SMOOTHING = 0.35

export interface DownloadHooks {
  context: RequestContext
  globalLimiter: RateLimiter
  retries: number
  /** Picks a free file name once the server has suggested one. */
  chooseName(record: ItemRecord, suggested: string): void
  /** Finds a free final path at the moment of completion. */
  finalName(record: ItemRecord): string
}

/** What the manager needs from a running download, whichever way it fetches its file. */
export interface Runner {
  readonly speed: number
  readonly activeConnections: number
  readonly segments: SegmentPlan
  run(): Promise<boolean>
  stop(): void
  sample(): void
  checkpoint(): Promise<void>
  setConnections(count: number): void
}

/** A video keeps its pieces in a folder, whose name must not change when the title becomes known. */
export const partPath = (record: ItemRecord): string =>
  join(record.directory, record.video ? `Rivulet ${record.id.slice(0, 8)}.part` : `${record.filename}.part`)
export const finalPath = (record: ItemRecord): string => join(record.directory, record.filename)

export class Download implements Runner {
  readonly limiter: RateLimiter
  speed = 0
  private controller = new AbortController()
  private plan: SegmentPlan
  private file: FileHandle | null = null
  /** The address after redirects, reused until the server rejects it. */
  private resolved: string | undefined
  private workers = new Set<Promise<void>>()
  private workerCount = 0
  private target: number
  private lastError: unknown = null
  private fatal: unknown = null
  private sampled = { bytes: 0, at: performance.now() }

  constructor(private record: ItemRecord, private hooks: DownloadHooks) {
    this.limiter = new RateLimiter(record.speedLimit)
    this.plan = new SegmentPlan(structuredClone(record.segments))
    this.target = record.connections
    this.sampled.bytes = this.plan.received
    setMaxListeners(0, this.controller.signal)
  }

  get received(): number {
    return this.plan.received
  }

  get activeConnections(): number {
    return this.workerCount
  }

  get segments(): SegmentPlan {
    return this.plan
  }

  stop(): void {
    this.controller.abort()
  }

  setConnections(count: number): void {
    this.target = count
    if (this.record.status === 'downloading' && this.record.resumable) this.spawn()
  }

  sample(): void {
    const now = performance.now()
    const seconds = (now - this.sampled.at) / 1000
    if (seconds < 0.2) return
    const received = this.received
    const current = Math.max(0, received - this.sampled.bytes) / seconds
    this.speed = this.speed ? this.speed + (current - this.speed) * PROGRESS_SPEED_SMOOTHING : current
    this.sampled = { bytes: received, at: now }
  }

  /** Records only progress that has reached the disk, so a crash cannot leave gaps. */
  async checkpoint(): Promise<void> {
    const segments: Segment[] = structuredClone(this.plan.segments)
    await this.file?.datasync()
    this.record.segments = segments
  }

  /** Resolves true when the file is complete and false when it was stopped. */
  async run(): Promise<boolean> {
    const { record } = this
    const { signal } = this.controller
    try {
      record.status = 'connecting'
      const details = await this.probeWithRetry()
      this.applyProbe(details)
      await this.prepareFile()
      record.status = 'downloading'
      this.spawn()
      while (this.workers.size) await Promise.race(this.workers)
      if (this.fatal) throw this.fatal
      if (signal.aborted) return false
      if (!this.plan.finished) throw this.lastError ?? new Error('The download stopped early')
      await this.checkpoint()
      await this.closeFile()
      await this.finish()
      return true
    } catch (error) {
      if (signal.aborted && !this.fatal) return false
      throw error
    } finally {
      this.speed = 0
      if (this.file) {
        await this.checkpoint().catch(() => {})
        await this.closeFile().catch(() => {})
      }
    }
  }

  private async probeWithRetry(): Promise<ProbeDetails> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await probe(this.hooks.context, this.controller.signal)
      } catch (error) {
        const permanent = error instanceof HttpError && error.status < 500 && error.status !== 429
        if (this.controller.signal.aborted || permanent || isFatal(error) || attempt > this.hooks.retries) throw error
        await this.backoff(attempt, error)
      }
    }
  }

  private applyProbe(details: ProbeDetails): void {
    const { record } = this
    const started = this.received > 0
    if (started && record.resumable) {
      const changed =
        details.size !== record.size ||
        (!!record.etag && !!details.etag && record.etag !== details.etag) ||
        (!record.etag && !!record.lastModified && !!details.lastModified && record.lastModified !== details.lastModified)
      if (!details.resumable) throw new FatalError('The server no longer supports resuming. Restart the download')
      if (changed) throw new FatalError('The file changed on the server. Restart the download')
    }
    this.resolved = details.url
    record.size = details.size
    record.resumable = details.resumable
    record.etag = details.etag
    record.lastModified = details.lastModified
    if (!started) this.hooks.chooseName(record, details.filename)
  }

  private async prepareFile(): Promise<void> {
    const { record } = this
    await mkdir(record.directory, { recursive: true })
    const path = partPath(record)
    const existing = await stat(path).catch(() => null)
    if (existing && record.resumable && this.plan.segments.length && existing.size === record.size) {
      this.file = await openFile(path, 'r+')
      return
    }
    const segments = record.resumable
      ? SegmentPlan.fresh(record.size, this.target)
      : [{ start: 0, end: record.size >= 0 ? record.size : UNKNOWN_END, pos: 0 }]
    this.plan = new SegmentPlan(segments)
    this.sampled.bytes = 0
    if (record.size > 0) {
      const disk = await statfs(record.directory)
      if (disk.bavail * disk.bsize < record.size) throw new FatalError('Not enough free disk space')
    }
    this.file = await openFile(path, 'w+')
    if (record.resumable) {
      // Without this NTFS writes zeros up to the last segment before the first byte lands there.
      if (process.platform === 'win32') {
        await promisify(execFile)('fsutil', ['sparse', 'setflag', path], { windowsHide: true }).catch(() => {})
      }
      await this.file.truncate(record.size)
    }
    record.segments = structuredClone(segments)
  }

  private spawn(): void {
    const wanted = this.record.resumable ? this.target : 1
    while (this.workerCount < wanted && !this.controller.signal.aborted) {
      const segment = this.plan.claim()
      if (!segment) return
      this.workerCount++
      const worker = this.work(segment).finally(() => {
        this.workerCount--
        this.workers.delete(worker)
      })
      this.workers.add(worker)
    }
  }

  private get surplus(): boolean {
    return this.workerCount > Math.max(1, this.target) && !!this.record.resumable
  }

  private async work(first: Segment): Promise<void> {
    let segment: Segment | null = first
    while (segment) {
      try {
        await this.fetchSegment(segment)
      } catch (error) {
        this.lastError = error
        if (isFatal(error)) {
          this.fatal ??= error
          this.controller.abort()
        }
        // The other connections pick up whatever this one leaves behind.
        return
      } finally {
        this.plan.release(segment)
      }
      if (this.controller.signal.aborted || this.surplus) return
      segment = this.record.resumable ? this.plan.claim() : null
    }
  }

  private async fetchSegment(segment: Segment): Promise<void> {
    const { signal } = this.controller
    let failures = 0
    while (segment.pos < segment.end && !signal.aborted && !this.surplus) {
      const before = segment.pos
      const from = this.resolved
      try {
        await this.stream(segment, from)
      } catch (error) {
        if (signal.aborted) return
        if (isFatal(error)) throw error
        if (segment.pos > before) failures = 0
        failures++
        if (error instanceof HttpError) {
          const busy = [403, 429, 503].includes(error.status)
          // The server caps connections per user, so carry on with those it accepted.
          if (busy && this.workerCount > 1) throw error
          if (error.status < 500 && error.status !== 429) {
            if (from === undefined) throw error
            // A signed redirect target can expire; go through the original link again.
            this.resolved = undefined
          }
        }
        if (failures > this.hooks.retries) throw error
        if (!this.record.resumable) segment.pos = segment.start
        await this.backoff(failures, error)
      }
    }
  }

  private async backoff(attempt: number, error: unknown): Promise<void> {
    const wait = Math.min(30_000, 500 * 2 ** (attempt - 1))
    const asked = error instanceof HttpError ? error.retryAfterMs : 0
    await sleep(Math.max(wait, asked), undefined, { signal: this.controller.signal }).catch(() => {})
  }

  private async stream(segment: Segment, from: string | undefined): Promise<void> {
    const { record, hooks } = this
    const { signal } = this.controller
    const ranged = !!record.resumable
    const strongEtag = record.etag && !record.etag.startsWith('W/') ? record.etag : undefined
    const response = await open(hooks.context, signal, {
      from,
      range: ranged ? `bytes=${segment.pos}-${segment.end - 1}` : undefined,
      validator: strongEtag ?? record.lastModified
    })
    this.resolved ??= response.url
    try {
      if (ranged) this.checkRange(response.status, response.headers, segment.pos)
      for await (const data of response.body) {
        const chunk = data as Buffer
        await hooks.globalLimiter.take(chunk.length, signal)
        await this.limiter.take(chunk.length, signal)
        if (signal.aborted) return
        // The end can move closer while streaming, when another connection takes the tail.
        const length = Math.min(chunk.length, segment.end - segment.pos)
        if (length > 0) await this.write(chunk, length, segment.pos)
        segment.pos += length
        if (segment.pos >= segment.end || this.surplus) return
      }
    } finally {
      discard(response.body)
    }
    if (record.size < 0) {
      segment.end = segment.pos
      record.size = segment.pos
    } else if (segment.pos < segment.end) {
      throw new Error('The connection closed before the download finished')
    }
  }

  private checkRange(status: number, headers: Record<string, string | undefined>, position: number): void {
    const { record } = this
    const range = /bytes (\d+)-\d+\/(\d+|\*)/.exec(headers['content-range'] ?? '')
    if (status === 206 && range && Number(range[1]) === position && (range[2] === '*' || Number(range[2]) === record.size)) {
      return
    }
    if ((headers.etag && record.etag && headers.etag !== record.etag) || (range && Number(range[2]) !== record.size)) {
      throw new FatalError('The file changed on the server. Restart the download')
    }
    throw new Error('The server did not send the requested part of the file')
  }

  private async write(chunk: Buffer, length: number, position: number): Promise<void> {
    let offset = 0
    while (offset < length) {
      const { bytesWritten } = await this.file!.write(chunk, offset, length - offset, position + offset)
      offset += bytesWritten
    }
  }

  private async closeFile(): Promise<void> {
    const file = this.file
    this.file = null
    await file?.close()
  }

  private async finish(): Promise<void> {
    const { record } = this
    const part = partPath(record)
    if (record.checksum) {
      record.status = 'verifying'
      const hash = createHash(record.checksum.algorithm)
      for await (const chunk of createReadStream(part, { signal: this.controller.signal })) hash.update(chunk)
      record.checksumOk = hash.digest('hex') === record.checksum.expected.toLowerCase()
      if (!record.checksumOk) {
        throw new FatalError('The checksum does not match, so the file may be damaged or altered. Restart the download')
      }
    }
    record.filename = this.hooks.finalName(record)
    await rename(part, finalPath(record))
    await markFromInternet(finalPath(record))
  }
}

/** Lets Windows SmartScreen check the file when it is opened. */
export async function markFromInternet(path: string): Promise<void> {
  if (process.platform !== 'win32') return
  await writeFile(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {})
}

export async function deletePart(record: ItemRecord): Promise<void> {
  if (record.filename) await rm(partPath(record), { force: true, recursive: !!record.video, maxRetries: 10, retryDelay: 100 })
}
