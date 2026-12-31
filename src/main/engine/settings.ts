import type { Category, Settings } from '../../shared/types'

const CATEGORIES: Category[] = [
  { name: 'Video', folder: 'Video', extensions: ['mp4', 'mkv', 'webm', 'avi', 'mov', 'wmv', 'm4v', 'mpg', 'mpeg', 'ts', 'flv', '3gp'] },
  { name: 'Music', folder: 'Music', extensions: ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'wma'] },
  { name: 'Documents', folder: 'Documents', extensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'epub', 'odt', 'rtf'] },
  { name: 'Programs', folder: 'Programs', extensions: ['exe', 'msi', 'msix', 'appx', 'apk', 'dmg', 'deb', 'rpm', 'jar'] },
  { name: 'Archives', folder: 'Archives', extensions: ['zip', 'rar', '7z', 'gz', 'tar', 'bz2', 'xz', 'zst', 'iso', 'img'] },
  { name: 'Images', folder: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff', 'avif', 'psd'] }
]

export function defaultSettings(downloadDirectory: string): Settings {
  return {
    downloadDirectory,
    useCategoryFolders: true,
    categories: CATEGORIES,
    maxConcurrent: 3,
    connections: 8,
    speedLimit: 2 * 1024 * 1024,
    speedLimitEnabled: false,
    retries: 5,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    proxyMode: 'system',
    proxyUrl: '',
    schedule: { enabled: false, start: '23:00', stop: '07:00', days: [0, 1, 2, 3, 4, 5, 6] },
    watchClipboard: false,
    closeToTray: true,
    launchAtLogin: false,
    notifications: true,
    checkForUpdates: true,
    browserIntegration: true,
    confirmBrowserDownloads: true,
    theme: 'system'
  }
}

export const MAX_CONNECTIONS = 32

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const number = Math.round(Number(value))
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback
}

/** Fills gaps from older versions and rejects values the engine cannot use. */
export function normalizeSettings(input: Partial<Settings>, defaults: Settings): Settings {
  const merged: Settings = { ...defaults, ...input, schedule: { ...defaults.schedule, ...input.schedule } }
  merged.maxConcurrent = clamp(merged.maxConcurrent, 1, 20, defaults.maxConcurrent)
  merged.connections = clamp(merged.connections, 1, MAX_CONNECTIONS, defaults.connections)
  merged.speedLimit = clamp(merged.speedLimit, 1024, 1e12, defaults.speedLimit)
  merged.retries = clamp(merged.retries, 0, 100, defaults.retries)
  merged.downloadDirectory ||= defaults.downloadDirectory
  merged.userAgent = merged.userAgent.trim() || defaults.userAgent
  const time = /^([01]\d|2[0-3]):[0-5]\d$/
  if (!time.test(merged.schedule.start)) merged.schedule.start = defaults.schedule.start
  if (!time.test(merged.schedule.stop)) merged.schedule.stop = defaults.schedule.stop
  return merged
}
