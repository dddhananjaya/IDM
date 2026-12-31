import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { AddRequest, FoundVideo, ItemPatch, ItemRecord, ItemView, ProbeResult, Secrets, Settings } from '../../shared/types'
import { isDownloadUrl } from '../../shared/batch'
import { deletePart, Download, finalPath, partPath, type Runner } from './download'
import { describeError, isFatal } from './errors'
import { categorize, sanitizeFilename, uniqueName } from './filename'
import { findVideos, matchVideo, scanPage, type Scan } from './find'
import { probe, type RequestContext } from './http'
import { RateLimiter } from './limiter'
import { isScheduleOpen } from './schedule'
import { SegmentPlan } from './segments'
import { MAX_CONNECTIONS } from './settings'
import type { JsonStore } from './store'
import { VideoDownload, videoName } from './video'
import type { VideoTools } from './ytdlp'

const CHECKPOINT_MS = 4000
const TICK_MS = 500

export interface StoredItem extends ItemRecord {
  /** Encrypted form of the item's `Secrets`. */
  sealed?: string
}

export interface ManagerOptions {
  store: JsonStore<StoredItem[]>
  settings: Settings
  resolveSystemProxy?(url: string): Promise<string | null>
  /** Encrypts secrets for storage. Returning null keeps them out of the file. */
  seal?(text: string): string | null
  unseal?(sealed: string): string | null
  now?(): Date
  /** Without these, only plain files can be downloaded. */
  videoTools?(): VideoTools
  /** Opens a page unseen and reports the videos that it plays. */
  scan?: Scan
}

interface Events {
  change: []
  completed: [ItemRecord]
  failed: [ItemRecord]
}

const connections = (count: number | undefined, fallback: number): number =>
  Math.min(MAX_CONNECTIONS, Math.max(1, Math.round(count || fallback)))

export class Manager extends EventEmitter<Events> {
  private items: ItemRecord[] = []
  private secrets = new Map<string, Secrets>()
  private running = new Map<string, { download: Runner; done: Promise<void> }>()
  private limiter = new RateLimiter()
  private settings: Settings
  private timer: NodeJS.Timeout | null = null
  private lastCheckpoint = 0
  private closing = false

  constructor(private options: ManagerOptions) {
    super()
    this.settings = options.settings
    this.applySettings(options.settings)
  }

  async start(): Promise<void> {
    for (const { sealed, ...item } of await this.options.store.load([])) {
      // Whatever was running when the app closed carries on from its last checkpoint.
      if (['connecting', 'downloading', 'verifying', 'finishing'].includes(item.status)) item.status = 'queued'
      const text = sealed && this.options.unseal?.(sealed)
      if (text) this.secrets.set(item.id, JSON.parse(text))
      this.items.push(item)
    }
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.tick()
  }

  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    if (this.timer) clearInterval(this.timer)
    const running = [...this.running.values()]
    const ids = new Set(this.running.keys())
    for (const { download } of running) download.stop()
    await Promise.all(running.map((r) => r.done))
    for (const item of this.items) if (ids.has(item.id) && item.status === 'paused') item.status = 'queued'
    await this.save()
  }

  applySettings(settings: Settings): void {
    this.settings = settings
    this.shareLimit()
    this.emit('change')
  }

  get scheduleOpen(): boolean {
    return isScheduleOpen(this.settings.schedule, this.options.now?.())
  }

  get activeCount(): number {
    return this.running.size
  }

  views(): ItemView[] {
    return this.items.map((item) => {
      const download = this.running.get(item.id)?.download
      const plan = download?.segments ?? new SegmentPlan(item.segments)
      const received = item.status === 'completed' ? Math.max(0, item.size) : plan.received
      const speed = download?.speed ?? 0
      return {
        ...item,
        segments: plan.view(),
        received,
        speed,
        eta: speed > 0 && item.size > 0 ? (item.size - received) / speed : null,
        activeConnections: download?.activeConnections ?? 0
      }
    })
  }

  async probe(request: AddRequest, signal = AbortSignal.timeout(30_000)): Promise<ProbeResult> {
    const { url, filename, size, resumable, mime } = await probe(this.context(request, request.secrets), signal)
    return { url, filename, size, resumable, mime }
  }

  findVideos(request: AddRequest, signal: AbortSignal): Promise<FoundVideo[]> {
    if (!isDownloadUrl(request.url)) throw new Error('Only http and https links can be downloaded')
    return findVideos(this.videoTools(), request, (url) => this.proxyFor(url), this.options.scan, signal)
  }

  async add(request: AddRequest): Promise<string> {
    if (!isDownloadUrl(request.url)) throw new Error('Only http and https links can be downloaded')
    const id = randomUUID()
    const named = request.filename || decodeName(request.url)
    const suggested = request.video
      ? videoName(named, request.video.audioOnly ? '.mp3' : '.mp4')
      : sanitizeFilename(named)
    const category = categorize(suggested, this.settings.categories)
    const item: ItemRecord = {
      id,
      url: request.url,
      filename: '',
      filenameLocked: !!request.filename,
      directory: request.directory || this.directoryFor(category),
      category,
      status: request.autoStart === false ? 'paused' : 'queued',
      size: -1,
      resumable: null,
      segments: [],
      connections: connections(request.connections, this.settings.connections),
      speedLimit: Math.max(0, request.speedLimit ?? 0),
      checksum: request.checksum,
      referer: request.referer,
      userAgent: request.userAgent,
      startAt: request.startAt,
      video: request.video,
      createdAt: Date.now()
    }
    item.filename = this.freeName(item, suggested)
    if (request.secrets && Object.values(request.secrets).some(Boolean)) this.secrets.set(id, request.secrets)
    this.items.push(item)
    await this.save()
    this.tick()
    return id
  }

  /** Starts now, even outside the schedule. The limit on running downloads still applies. */
  resume(id: string): void {
    const item = this.find(id)
    if (this.running.has(id) || item.status === 'completed') return
    item.status = 'queued'
    item.forced = true
    item.startAt = undefined
    item.error = undefined
    this.tick()
  }

  async pause(id: string): Promise<void> {
    const item = this.find(id)
    if (item.status === 'completed' || item.status === 'error') return
    item.forced = false
    await this.halt(id)
    if (['queued', 'paused'].includes(item.status)) item.status = 'paused'
    this.changed()
  }

  async restart(id: string): Promise<void> {
    const item = this.find(id)
    await this.halt(id)
    if (item.status !== 'completed') await deletePart(item)
    else item.filename = this.freeName(item, item.filename)
    Object.assign(item, {
      segments: [],
      size: -1,
      resumable: null,
      etag: undefined,
      lastModified: undefined,
      checksumOk: undefined,
      completedAt: undefined,
      status: 'paused'
    } satisfies Partial<ItemRecord>)
    this.resume(id)
  }

  async remove(id: string, deleteFile: boolean): Promise<void> {
    const item = this.find(id)
    await this.halt(id)
    if (item.status === 'completed') {
      if (deleteFile) await rm(finalPath(item), { force: true })
    } else {
      await deletePart(item)
    }
    this.items = this.items.filter((i) => i !== item)
    this.secrets.delete(id)
    this.changed()
  }

  /** Changes one download. A new address keeps the bytes already received. */
  async patch(id: string, patch: ItemPatch): Promise<void> {
    const item = this.find(id)
    const download = this.running.get(id)?.download
    if (patch.speedLimit !== undefined) {
      item.speedLimit = Math.max(0, patch.speedLimit)
      if (download instanceof Download) download.limiter.setRate(item.speedLimit)
      this.shareLimit()
    }
    if (patch.connections !== undefined) {
      item.connections = connections(patch.connections, item.connections)
      download?.setConnections(item.connections)
    }
    if (patch.url !== undefined && patch.url !== item.url) {
      if (!isDownloadUrl(patch.url)) throw new Error('Only http and https links can be downloaded')
      await this.halt(id)
      // Credentials belong to the old site, so they must not follow to another one.
      if (new URL(patch.url).origin !== new URL(item.url).origin) this.secrets.delete(id)
      item.url = patch.url
      // A new link to the same file often has new validators; the size check still applies.
      item.etag = undefined
      item.lastModified = undefined
      this.resume(id)
    }
    this.changed()
  }

  /** Moves a download past its neighbour in the waiting order. */
  move(id: string, direction: -1 | 1): void {
    const waiting = this.items.filter((i) => i.status === 'queued')
    const other = waiting[waiting.findIndex((i) => i.id === id) + direction]
    if (!other || !waiting.some((i) => i.id === id)) return
    const a = this.items.findIndex((i) => i.id === id)
    const b = this.items.indexOf(other)
    ;[this.items[a], this.items[b]] = [this.items[b], this.items[a]]
    this.changed()
  }

  find(id: string): ItemRecord {
    const item = this.items.find((i) => i.id === id)
    if (!item) throw new Error('This download is no longer in the list')
    return item
  }

  directoryFor(category: string): string {
    const folder = this.settings.categories.find((c) => c.name === category)?.folder
    return this.settings.useCategoryFolders && folder
      ? join(this.settings.downloadDirectory, folder)
      : this.settings.downloadDirectory
  }

  private changed(): void {
    void this.save().catch((error) => console.error('Could not save the download list:', error))
    this.emit('change')
  }

  private save(): Promise<void> {
    return this.options.store.save(
      this.items.map((item) => {
        const secrets = this.secrets.get(item.id)
        const sealed = secrets && item.status !== 'completed' ? this.options.seal?.(JSON.stringify(secrets)) : null
        return sealed ? { ...item, sealed } : item
      })
    )
  }

  private tick(): void {
    if (this.closing) return
    const open = this.scheduleOpen
    for (const [id, { download }] of this.running) {
      download.sample()
      const item = this.find(id)
      if (!open && !item.forced) void this.requeue(id)
    }
    for (const item of this.items) {
      if (this.running.size >= this.settings.maxConcurrent) break
      if (item.status !== 'queued' || this.running.has(item.id)) continue
      if (item.startAt && item.startAt > Date.now()) continue
      if (!open && !item.forced) continue
      this.launch(item)
    }
    if (this.running.size && Date.now() - this.lastCheckpoint > CHECKPOINT_MS) {
      this.lastCheckpoint = Date.now()
      const checkpoints = [...this.running.values()].map((r) => r.download.checkpoint().catch(() => {}))
      void Promise.all(checkpoints).then(() => !this.closing && this.changed())
    }
    this.emit('change')
  }

  /** The schedule window closed: stop, and wait for the next one. */
  private async requeue(id: string): Promise<void> {
    await this.halt(id)
    const item = this.items.find((i) => i.id === id)
    if (item?.status === 'paused') item.status = 'queued'
    this.changed()
  }

  private async halt(id: string): Promise<void> {
    const entry = this.running.get(id)
    entry?.download.stop()
    await entry?.done
  }

  private launch(item: ItemRecord): void {
    item.error = undefined
    item.status = 'connecting'
    const download = item.video ? this.videoDownload(item) : new Download(item, {
      context: this.context(item, this.secrets.get(item.id)),
      globalLimiter: this.limiter,
      retries: this.settings.retries,
      chooseName: (record, suggested) => this.applyName(record, suggested),
      finalName: (record) => uniqueName(record.directory, record.filename, existsSync)
    })
    const done = download
      .run()
      .then((completed) => {
        item.status = completed ? 'completed' : 'paused'
        if (completed) item.completedAt = Date.now()
      })
      .catch((error) => {
        item.status = 'error'
        item.error = describeError(error)
        if (!isFatal(error)) console.error(`Download failed: ${item.filename}: ${item.error}`)
      })
      .then(() => {
        this.running.delete(item.id)
        this.shareLimit()
        if (item.status === 'completed') {
          this.secrets.delete(item.id)
          this.emit('completed', item)
        } else if (item.status === 'error') {
          this.emit('failed', item)
        }
        if (this.closing) return
        this.changed()
        this.tick()
      })
    this.running.set(item.id, { download, done })
    this.shareLimit()
  }

  private videoDownload(item: ItemRecord): VideoDownload {
    return new VideoDownload(item, {
      tools: this.videoTools(),
      secrets: () => this.secrets.get(item.id),
      resolveProxy: (url) => this.proxyFor(url),
      retries: this.settings.retries,
      chooseName: (record, suggested) => this.applyName(record, suggested),
      finalName: (record) => uniqueName(record.directory, record.filename, existsSync),
      refresh: async (record, signal) => {
        if (!this.options.scan) return
        const found = await scanPage(this.videoTools(), record.video!.page!, (url) => this.proxyFor(url), this.options.scan, signal)
        const fresh = matchVideo(record.url, found)?.request
        if (!fresh) return
        record.url = fresh.url
        if (fresh.secrets) this.secrets.set(record.id, fresh.secrets)
      }
    })
  }

  private videoTools(): VideoTools {
    const tools = this.options.videoTools?.()
    if (!tools) throw new Error('Video downloads are not available')
    return tools
  }

  /** Videos arrive through another program, so each gets a fixed part of the total limit. */
  private shareLimit(): void {
    const total = this.settings.speedLimitEnabled ? this.settings.speedLimit : 0
    const videos = [...this.running].filter(([, r]) => r.download instanceof VideoDownload)
    const share = total / Math.max(1, this.running.size)
    this.limiter.setRate(videos.length && videos.length < this.running.size ? total - share * videos.length : total)
    for (const [id, { download }] of videos) {
      const own = this.find(id).speedLimit
      ;(download as VideoDownload).setRate(own && share ? Math.min(own, share) : own || share)
    }
  }

  private applyName(record: ItemRecord, suggested: string): void {
    const previous = record.category
    let name = record.filenameLocked ? record.filename : suggested
    if (record.filenameLocked && !extname(name)) name += extname(suggested)
    record.category = categorize(name, this.settings.categories)
    // Follow the category only while the folder is still the automatic one.
    if (record.directory === this.directoryFor(previous)) record.directory = this.directoryFor(record.category)
    record.filename = this.freeName(record, name)
  }

  private freeName(record: ItemRecord, name: string): string {
    const others = this.items.filter((i) => i !== record && i.status !== 'completed')
    const claimed = new Set(others.flatMap((i) => [finalPath(i), partPath(i)]).map((p) => p.toLowerCase()))
    // An earlier attempt at this download may have left its own partial file.
    const own = record.segments.length ? partPath(record) : null
    return uniqueName(record.directory, name, (path) => {
      const part = `${path}.part`
      return existsSync(path) || (part !== own && existsSync(part)) || claimed.has(path.toLowerCase())
    })
  }

  private context(source: Pick<AddRequest, 'url' | 'referer' | 'userAgent'>, secrets?: Secrets): RequestContext {
    return {
      url: source.url,
      referer: source.referer,
      userAgent: source.userAgent || this.settings.userAgent,
      secrets,
      resolveProxy: (url) => this.proxyFor(url)
    }
  }

  async proxyFor(url: string): Promise<string | null> {
    if (this.settings.proxyMode === 'manual') return this.settings.proxyUrl || null
    if (this.settings.proxyMode === 'system') return (await this.options.resolveSystemProxy?.(url)) ?? null
    return null
  }
}

function decodeName(url: string): string {
  const last = new URL(url).pathname.split('/').pop() || new URL(url).hostname
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}
