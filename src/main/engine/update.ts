import { rm } from 'node:fs/promises'
import type { ItemRecord, UpdateState } from '../../shared/types'
import { deletePart, Download, finalPath } from './download'
import { describeError, FatalError } from './errors'
import { discard, open } from './http'
import { RateLimiter } from './limiter'

const MAX_MANIFEST = 64 * 1024
const CONNECTIONS = 4

export interface Release {
  version: string
  url: string
  sha256: string
  notes: string
}

/** Compares versions such as 0.10.2. Positive when `a` is newer. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((v) => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i]
  return 0
}

/** An update runs as a program, so it must not come over a connection that others can change. */
function requireSecure(url: string): void {
  const { protocol, hostname } = new URL(url)
  if (protocol !== 'https:' && hostname !== '127.0.0.1') throw new FatalError('Updates must come from an https address')
}

/** Reads update.json. The installer's address may be relative to it. */
export function parseRelease(text: string, manifestUrl: string): Release {
  let data: Record<string, unknown> | null = null
  try {
    // Notepad may put a byte order mark in front.
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    // Reported below. Some sites answer with a web page when the file is missing.
  }
  const { version, file, sha256, notes } = data ?? {}
  if (
    typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
    typeof file !== 'string' || !file ||
    typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)
  ) {
    throw new FatalError('The update information on the website is missing or damaged')
  }
  const url = new URL(file, manifestUrl).href
  requireSecure(url)
  return { version, url, sha256, notes: typeof notes === 'string' ? notes.trim().slice(0, 1000) : '' }
}

export interface UpdaterOptions {
  manifestUrl: string
  currentVersion: string
  /** Where the installer is kept until it has run. */
  directory: string
  resolveProxy(url: string): Promise<string | null>
  onChange(state: UpdateState): void
  /** Closes the app and runs the installer. */
  install(path: string): void
}

/** Looks for a newer version on the website, and fetches its installer when the user agrees. */
export class Updater {
  state: UpdateState = { phase: 'idle', version: '', notes: '', percent: 0, error: '' }
  private release: Release | null = null
  private record: ItemRecord | null = null
  private download: Download | null = null

  constructor(private options: UpdaterOptions) {}

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    this.options.onChange(this.state)
  }

  private context(url: string) {
    return {
      url,
      userAgent: `Mozilla/5.0 (compatible; Rivulet/${this.options.currentVersion})`,
      resolveProxy: this.options.resolveProxy
    }
  }

  /** `quiet` leaves out errors, for checks that the user did not ask for. */
  async check(quiet = false): Promise<UpdateState> {
    if (['checking', 'downloading', 'installing'].includes(this.state.phase)) return this.state
    this.set({ phase: 'checking', error: '' })
    try {
      const release = await this.fetchRelease()
      const newer = compareVersions(release.version, this.options.currentVersion) > 0
      this.release = newer ? release : null
      this.set({ phase: newer ? 'available' : 'current', version: release.version, notes: release.notes })
    } catch (error) {
      this.set({ phase: this.release ? 'available' : 'idle', error: quiet ? '' : describeError(error) })
    }
    return this.state
  }

  private async fetchRelease(): Promise<Release> {
    const { manifestUrl } = this.options
    requireSecure(manifestUrl)
    const signal = AbortSignal.timeout(30_000)
    const { body, url } = await open(this.context(manifestUrl), signal, { check: requireSecure, fresh: true })
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of body) {
        chunks.push(chunk as Buffer)
        size += (chunk as Buffer).length
        if (size > MAX_MANIFEST) throw new FatalError('The update information on the website is missing or damaged')
      }
      return parseRelease(Buffer.concat(chunks).toString('utf8'), url)
    } finally {
      discard(body)
    }
  }

  async install(): Promise<void> {
    const { release } = this
    if (!release || this.state.phase !== 'available') return
    this.set({ phase: 'downloading', percent: 0, error: '' })
    // After a dropped connection the same record carries on where it stopped.
    if (this.record?.url !== release.url || this.record.checksum?.expected !== release.sha256) await this.forget()
    const record = (this.record ??= this.newRecord(release))
    const download = (this.download = new Download(record, {
      context: this.context(release.url),
      globalLimiter: new RateLimiter(),
      retries: 5,
      chooseName: () => {},
      finalName: () => record.filename
    }))
    const timer = setInterval(() => {
      const percent = record.size > 0 ? Math.floor((download.segments.received / record.size) * 100) : 0
      if (percent !== this.state.percent) this.set({ percent })
    }, 500)
    try {
      await rm(finalPath(record), { force: true })
      if (!(await download.run())) return this.set({ phase: 'available' })
      this.set({ phase: 'installing', percent: 100 })
      this.options.install(finalPath(record))
    } catch (error) {
      // A wrong checksum or a file that changed on the server: only a new start can help.
      if (error instanceof FatalError) await this.forget()
      this.set({ phase: 'available', error: describeError(error) })
    } finally {
      clearInterval(timer)
      this.download = null
    }
  }

  stop(): void {
    this.download?.stop()
  }

  private async forget(): Promise<void> {
    if (this.record) await deletePart(this.record).catch(() => {})
    this.record = null
  }

  private newRecord(release: Release): ItemRecord {
    return {
      id: 'update',
      url: release.url,
      filename: `Rivulet-Setup-${release.version}.exe`,
      filenameLocked: true,
      directory: this.options.directory,
      category: '',
      status: 'queued',
      size: -1,
      resumable: null,
      segments: [],
      connections: CONNECTIONS,
      speedLimit: 0,
      checksum: { algorithm: 'sha256', expected: release.sha256 },
      createdAt: Date.now()
    }
  }
}
