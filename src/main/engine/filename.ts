import { basename, extname, join } from 'node:path'
import type { Category } from '../../shared/types'

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i
const MAX_LENGTH = 200

const EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/x-7z-compressed': '.7z',
  'application/vnd.rar': '.rar',
  'application/gzip': '.gz',
  'application/json': '.json',
  'application/x-msdownload': '.exe',
  'application/x-msi': '.msi',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'text/html': '.html',
  'text/plain': '.txt',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv'
}

/** Makes any server- or user-supplied name safe as a single Windows file name. */
export function sanitizeFilename(name: string): string {
  let clean = name
    .replace(/^.*[\\/]/, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
  if (!clean || /^\.+$/.test(clean)) clean = 'download'
  if (RESERVED.test(clean)) clean = `_${clean}`
  if (clean.length > MAX_LENGTH) {
    const ext = extname(clean).slice(0, 20)
    clean = clean.slice(0, MAX_LENGTH - ext.length) + ext
  }
  return clean
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

export function parseContentDisposition(header: string | undefined): string | null {
  if (!header) return null
  const extended = /filename\*\s*=\s*([\w-]*)'[^']*'([^;]+)/i.exec(header)
  if (extended) {
    const value = extended[2].trim().replace(/^"|"$/g, '')
    if (/^iso-8859-1$/i.test(extended[1])) {
      return value.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    }
    return decode(value)
  }
  const quoted = /filename\s*=\s*"((?:\\.|[^"\\])*)"/i.exec(header)
  const plain = quoted ? quoted[1].replace(/\\(.)/g, '$1') : /filename\s*=\s*([^;]+)/i.exec(header)?.[1].trim()
  if (!plain) return null
  // Node reads headers as latin1, but many servers send raw UTF-8.
  const utf8 = Buffer.from(plain, 'latin1').toString('utf8')
  return decode(utf8.includes('\ufffd') ? plain : utf8)
}

export function pickFilename(url: string, disposition?: string, mime?: string): string {
  const fromHeader = parseContentDisposition(disposition)
  const fromUrl = decode(basename(new URL(url).pathname))
  const name = sanitizeFilename(fromHeader || fromUrl || 'download')
  if (extname(name)) return name
  return name + (EXTENSIONS[(mime ?? '').split(';')[0].trim().toLowerCase()] ?? '')
}

export function categorize(filename: string, categories: Category[]): string {
  const ext = extname(filename).slice(1).toLowerCase()
  return categories.find((c) => ext && c.extensions.includes(ext))?.name ?? 'Other'
}

/** "file.zip" becomes "file (1).zip" until `taken` says the path is free. */
export function uniqueName(directory: string, filename: string, taken: (path: string) => boolean): string {
  const compound = /(\.tar)?\.[^.]+$/i.exec(filename)?.[0] ?? ''
  const ext = compound === filename ? '' : compound
  const stem = filename.slice(0, filename.length - ext.length)
  let candidate = filename
  for (let n = 1; taken(join(directory, candidate)); n++) candidate = `${stem} (${n})${ext}`
  return candidate
}
