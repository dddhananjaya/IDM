import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Secrets } from '../../shared/types'
import { FatalError } from './errors'

export interface VideoTools {
  ytDlp: string
  ffmpeg: string
  plugins: string
  /** For short-lived files with cookies and passwords, and yt-dlp's own cache. */
  folder: string
  /** Runs the scripts that some sites, such as YouTube, use to hide their video links. */
  node: { path: string; env: Record<string, string> }
}

export interface VideoSource {
  url: string
  referer?: string
  origin?: string
  userAgent?: string
  secrets?: Secrets
  /** Null connects directly. */
  proxy: string | null
}

export interface RunOptions {
  signal: AbortSignal
  cwd?: string
  onLine?(line: string): void
}

/** The site or the video is the problem, so trying again cannot help. */
export class VideoError extends FatalError {}

/** yt-dlp brings its own list of trusted certificates, but some antivirus programs and offices add theirs to Windows. */
export class CertificateError extends Error {}
export const SYSTEM_CERTIFICATES = ['--compat-options', 'no-certifi']

/** One option per line, in the shell-like quoting that yt-dlp's configuration files use. */
const quote = (text: string): string => `'${text.replace(/[\0\r\n]+/g, ' ').replaceAll("'", `'"'"'`)}'`

export function cookieFile(url: string, cookies: string): string {
  const { hostname, protocol } = new URL(url)
  const lines = cookies.split(';').map((pair) => pair.trim()).filter((pair) => pair.includes('='))
  return cookieLines(
    lines.map((pair) => {
      const at = pair.indexOf('=')
      return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: hostname, path: '/', secure: protocol === 'https:' }
    })
  )
}

export function cookieLines(cookies: { name: string; value: string; domain?: string; path?: string; secure?: boolean }[]): string {
  const rows = cookies
    .filter((c) => c.domain && !/[\t\r\n]/.test(`${c.name}${c.value}${c.path}`))
    .map((c) => [c.domain, c.domain!.startsWith('.') ? 'TRUE' : 'FALSE', c.path || '/', c.secure ? 'TRUE' : 'FALSE', '0', c.name, c.value].join('\t'))
  return `# Netscape HTTP Cookie File\n${rows.join('\n')}\n`
}

/** On pages without a reader of their own, yt-dlp numbers the videos even when there is only one. */
export const cleanTitle = (title: string | undefined, extractor: string | undefined): string =>
  /^(generic|html5)$/i.test(extractor ?? '') ? (title ?? '').replace(/ \(1\)$/, '') : (title ?? '')

/** Runs yt-dlp and resolves with its output. Rejects with a plain explanation. */
export async function runYtDlp(tools: VideoTools, source: VideoSource, args: string[], options: RunOptions): Promise<string> {
  const { signal, onLine } = options
  // Options go through a file, because every program on the computer can read a command line.
  const folder = join(tools.folder, 'run', randomUUID())
  await mkdir(folder, { recursive: true, mode: 0o700 })
  try {
    const { secrets } = source
    const all = [
      '--no-plugin-dirs', '--plugin-dirs', tools.plugins,
      '--cache-dir', join(tools.folder, 'cache'),
      '--ffmpeg-location', tools.ffmpeg,
      '--no-js-runtimes', '--js-runtimes', `node:${tools.node.path}`,
      '--color', 'never', '--encoding', 'utf-8', '--no-playlist', '--socket-timeout', '30',
      '--proxy', source.proxy ?? ''
    ]
    if (source.referer) all.push('--referer', source.referer)
    if (source.origin) all.push('--add-headers', `Origin:${source.origin}`)
    if (source.userAgent) all.push('--user-agent', source.userAgent)
    if (secrets?.username) all.push('--username', secrets.username, '--password', secrets.password ?? '')
    const cookies = secrets?.cookieFile ?? (secrets?.cookies && cookieFile(source.url, secrets.cookies))
    if (cookies) {
      const path = join(folder, 'cookies.txt')
      await writeFile(path, cookies, { mode: 0o600 })
      all.push('--cookies', path)
    }
    // The link needs no `--` before it: only http and https links get this far.
    all.push(...args, source.url)
    const config = join(folder, 'options.txt')
    await writeFile(config, `# coding: utf-8\n${all.map(quote).join('\n')}\n`, { mode: 0o600 })
    if (signal.aborted) throw new Error('Stopped')
    const start = (extra: string[] = []): Promise<string> =>
      execute(tools, ['--ignore-config', '--config-locations', config, ...extra], options.cwd ?? folder, signal, onLine)
    return await start().catch((error) => {
      if (!(error instanceof CertificateError) || signal.aborted) throw error
      return start(SYSTEM_CERTIFICATES)
    })
  } finally {
    // Windows can hold on to a file for a moment after its program has ended.
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
  }
}

function execute(tools: VideoTools, args: string[], cwd: string, signal: AbortSignal, onLine?: (line: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ytDlp, args, {
      cwd,
      env: { ...process.env, ...tools.node.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Gives yt-dlp and the programs it starts one group that can be stopped together.
      detached: process.platform !== 'win32'
    })
    const stop = (): void => {
      if (child.pid === undefined || child.exitCode !== null) return
      if (process.platform === 'win32') {
        execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {})
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // It ended by itself.
        }
      }
    }
    signal.addEventListener('abort', stop)
    if (signal.aborted) stop()
    const output: string[] = []
    let errors = ''
    createInterface({ input: child.stdout }).on('line', (line) => (onLine ? onLine(line) : output.push(line)))
    child.stderr.setEncoding('utf8').on('data', (text: string) => (errors = (errors + text).slice(-20_000)))
    child.on('error', (error) => {
      signal.removeEventListener('abort', stop)
      reject((error as NodeJS.ErrnoException).code === 'ENOENT'
        ? new VideoError('The video tools are missing. Install Rivulet again')
        : error)
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (code === 0) resolve(output.join('\n'))
      else reject(explain(errors))
    })
  })
}

const PERMANENT: [RegExp, string][] = [
  [/unsupported url|no video formats found|there is no video/i, 'No video was found on this page'],
  [/\bdrm\b/i, 'This video is copy-protected (DRM), so it cannot be downloaded'],
  [/not a bot/i, 'The site wants proof that you are not a robot. Wait a while and try again'],
  [/video (is )?unavailable|has been removed/i, 'The site says this video is not available'],
  [/log ?in|sign ?in|private video|members-only|account credentials|--cookies/i, 'This video is only for people who are signed in to the site'],
  [/no space left|not enough space/i, 'The disk is full']
]

/** Turns yt-dlp's report into one short sentence. */
export function explain(report: string): Error {
  const lines = report.split(/\r?\n/).filter((line) => /^ERROR:/.test(line))
  const text = (lines.at(-1) ?? report.trim().split(/\r?\n/).at(-1) ?? '')
    .replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '')
    .split('; please report this issue')[0]
    .trim()
  const known = PERMANENT.find(([pattern]) => pattern.test(text))
  if (known) return new VideoError(known[1])
  if (/getaddrinfo|name or service not known|failed to resolve/i.test(text)) {
    return new Error('Could not find the server. Check the address and your connection')
  }
  if (/CERTIFICATE_VERIFY_FAILED/.test(text)) return new CertificateError('The security certificate of the site could not be checked')
  const status = /http error (\d+)/i.exec(text)?.[1]
  if (status === '404') return new VideoError('The site says this video does not exist (404)')
  if (status) return new Error(`The site refused the video (error ${status})`)
  return new Error(text.slice(0, 300) || 'The video could not be read')
}
