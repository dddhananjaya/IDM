export type Status = 'queued' | 'connecting' | 'downloading' | 'paused' | 'verifying' | 'finishing' | 'completed' | 'error'

export type HashAlgorithm = 'md5' | 'sha1' | 'sha256' | 'sha512'

/** A byte range of the file. `end` is exclusive; `pos` is the next byte to write. */
export interface Segment {
  start: number
  end: number
  pos: number
}

export interface SegmentView extends Segment {
  active: boolean
}

export interface Checksum {
  algorithm: HashAlgorithm
  expected: string
}

/** Sent only to the origin of the download's own address, and encrypted on disk. */
export interface Secrets {
  username?: string
  password?: string
  cookies?: string
  headers?: Record<string, string>
  /** Cookies of several sites, in Netscape format. Used for videos only. */
  cookieFile?: string
}

/** Present when the address is a page or stream to take a video from, not a file. */
export interface VideoOptions {
  /** The best quality up to this many lines; the best there is when missing. */
  height?: number
  /** Saves only the sound, as MP3. */
  audioOnly?: boolean
  /** Position on a page with several videos, from 1. */
  index?: number
  /** The page on which the address was found, for getting a new one when it expires. */
  page?: string
  /** Sent along because the video's server may ask for it. */
  origin?: string
}

export interface FoundVideo {
  title: string
  /** Seconds. */
  duration: number | null
  /** Available qualities, best first. Empty when not known yet. */
  heights: number[]
  live: boolean
  request: Pick<AddRequest, 'url' | 'referer' | 'userAgent' | 'secrets'> & { video: VideoOptions }
}

export interface AddRequest {
  url: string
  filename?: string
  directory?: string
  connections?: number
  /** Bytes per second; 0 means unlimited. */
  speedLimit?: number
  checksum?: Checksum
  referer?: string
  userAgent?: string
  secrets?: Secrets
  /** Epoch milliseconds. The download waits in the queue until then. */
  startAt?: number
  /** False adds the download paused. */
  autoStart?: boolean
  video?: VideoOptions
}

export interface ItemRecord {
  id: string
  url: string
  filename: string
  /** True when the user chose the name, so the server's suggestion is ignored. */
  filenameLocked: boolean
  directory: string
  category: string
  status: Status
  /** -1 until the server reports it. */
  size: number
  resumable: boolean | null
  etag?: string
  lastModified?: string
  segments: Segment[]
  connections: number
  speedLimit: number
  checksum?: Checksum
  checksumOk?: boolean
  referer?: string
  userAgent?: string
  startAt?: number
  video?: VideoOptions
  /** Runs regardless of the schedule window, because the user pressed Start. */
  forced?: boolean
  createdAt: number
  completedAt?: number
  error?: string
}

export interface ItemView extends Omit<ItemRecord, 'segments'> {
  segments: SegmentView[]
  received: number
  speed: number
  /** Seconds, or null when unknown. */
  eta: number | null
  activeConnections: number
}

export interface Category {
  name: string
  extensions: string[]
  /** Subfolder of the download folder. */
  folder: string
}

export interface Schedule {
  enabled: boolean
  /** "HH:MM", local time. */
  start: string
  stop: string
  /** 0 = Sunday. The day on which the window opens. */
  days: number[]
}

export interface Settings {
  downloadDirectory: string
  useCategoryFolders: boolean
  categories: Category[]
  maxConcurrent: number
  connections: number
  /** Bytes per second. Applies only while `speedLimitEnabled` is true. */
  speedLimit: number
  speedLimitEnabled: boolean
  retries: number
  userAgent: string
  proxyMode: 'system' | 'none' | 'manual'
  proxyUrl: string
  schedule: Schedule
  watchClipboard: boolean
  closeToTray: boolean
  launchAtLogin: boolean
  notifications: boolean
  checkForUpdates: boolean
  browserIntegration: boolean
  confirmBrowserDownloads: boolean
  theme: 'system' | 'light' | 'dark'
}

export interface ProbeResult {
  url: string
  filename: string
  size: number
  resumable: boolean
  mime: string
}

export interface AppInfo {
  version: string
  platform: string
  pairingCode: string
  integrationError: string | null
  /** Version of yt-dlp, which knows how each site plays its videos. */
  videoVersion: string
}

export interface UpdateState {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'installing'
  /** The newest version on the website; empty before the first check. */
  version: string
  notes: string
  percent: number
  error: string
}

export interface Snapshot {
  items: ItemView[]
  scheduleOpen: boolean
}

export type AddPrompt = Partial<AddRequest> & { source: 'browser' | 'clipboard' | 'drop' }

export type ItemAction = 'start' | 'pause' | 'restart' | 'open' | 'reveal' | 'moveUp' | 'moveDown'

export interface ItemPatch {
  url?: string
  connections?: number
  speedLimit?: number
}

/** What the preload script exposes to the window. */
export interface Api {
  snapshot(): Promise<Snapshot>
  settings(): Promise<Settings>
  info(): Promise<AppInfo>
  saveSettings(settings: Settings): Promise<Settings>
  probe(request: AddRequest): Promise<ProbeResult>
  /** Ends an earlier search that is still running. */
  findVideos(request: AddRequest): Promise<FoundVideo[]>
  stopFinding(): Promise<void>
  updateVideoSupport(): Promise<AppInfo>
  add(requests: AddRequest[]): Promise<string[]>
  action(ids: string[], action: ItemAction): Promise<void>
  patch(id: string, patch: ItemPatch): Promise<void>
  remove(ids: string[], deleteFiles: boolean): Promise<void>
  pickDirectory(current?: string): Promise<string | null>
  copyText(text: string): Promise<void>
  openExtensionFolder(): Promise<void>
  resetPairingCode(): Promise<AppInfo>
  updateState(): Promise<UpdateState>
  checkForUpdate(): Promise<UpdateState>
  /** Downloads the new version, then closes the app to install it. */
  installUpdate(): Promise<void>
  cancelUpdate(): Promise<void>
  onUpdate(listener: (state: UpdateState) => void): () => void
  onSnapshot(listener: (snapshot: Snapshot) => void): () => void
  onAddPrompt(listener: (prompt: AddPrompt) => void): () => void
}
