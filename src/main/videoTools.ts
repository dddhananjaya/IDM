import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import { CertificateError, explain, SYSTEM_CERTIFICATES, type VideoTools } from './engine/ytdlp'

const suffix = process.platform === 'win32' ? '.exe' : ''
const shipped = (): string => join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'video')
const folder = (): string => join(app.getPath('userData'), 'video')
const updated = (): string => join(folder(), `yt-dlp${suffix}`)

function readVersion(path: string, key: string): string {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))[key] ?? ''
  } catch {
    return ''
  }
}

const shippedVersion = (): string => readVersion(join(shipped(), 'tools', 'versions.json'), 'ytDlp')
const updatedVersion = (): string => (existsSync(updated()) ? readVersion(join(folder(), 'version.json'), 'version') : '')

// Versions are dates, such as 2026.12.12, so they sort as text.
export const videoVersion = (): string => (updatedVersion() > shippedVersion() ? updatedVersion() : shippedVersion())

export function videoTools(): VideoTools {
  return {
    ytDlp: updatedVersion() > shippedVersion() ? updated() : join(shipped(), 'tools', `yt-dlp${suffix}`),
    ffmpeg: join(shipped(), 'tools', `ffmpeg${suffix}`),
    plugins: join(shipped(), 'plugins'),
    folder: folder(),
    // Electron can act as Node.js, so there is no need to ship a second copy.
    node: { path: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
}

/** Removes files with cookies or passwords that a crash may have left behind. */
export const cleanVideoFolder = (): Promise<void> => rm(join(folder(), 'run'), { recursive: true, force: true })

/** Gets the newest yt-dlp from its makers. It checks the new file against their published checksums. */
export async function updateYtDlp(proxy: string | null): Promise<void> {
  await mkdir(folder(), { recursive: true })
  if (updatedVersion() <= shippedVersion()) await copyFile(join(shipped(), 'tools', `yt-dlp${suffix}`), updated())
  const run = (args: string[]): Promise<{ stdout: string }> =>
    promisify(execFile)(updated(), ['--ignore-config', ...args], { windowsHide: true, timeout: 5 * 60_000 })
  const update = (extra: string[] = []): Promise<unknown> =>
    run(['--proxy', proxy ?? '', '--update-to', 'stable', ...extra]).catch((error: { stderr?: string }) => {
      throw error.stderr ? explain(error.stderr) : error
    })
  await update().catch((error) => {
    if (!(error instanceof CertificateError)) throw error
    return update(SYSTEM_CERTIFICATES)
  })
  const { stdout } = await run(['--version'])
  await writeFile(join(folder(), 'version.json'), JSON.stringify({ version: stdout.trim() }))
}
