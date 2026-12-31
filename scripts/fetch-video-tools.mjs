// Puts yt-dlp and FFmpeg into video/tools, so the finished app needs no download of its own.
// Usage: node scripts/fetch-video-tools.mjs [win32|linux]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const YT_DLP = '2026.12.12'
const FFMPEG = '0.8.2'
const TOOLS = {
  win32: {
    ytDlp: ['yt-dlp.exe', '4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6'],
    ffmpeg: [
      'd9/07/73b19acba7237928a8199c5526d9370b842bf51db457c4cbe835d7d2b9cd/imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl',
      'c5d528e1daa9c17c71d7a600c31e1a0983ca739a20dd014159b2b7431b0b1ea7'
    ],
    suffix: '.exe'
  },
  linux: {
    ytDlp: ['yt-dlp_linux', '57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a'],
    ffmpeg: [
      '5d/14/3b70aad546d18016d41ab45f41046ea0ab857a9b353fdf12f3f07a7a6f15/imageio_ffmpeg-0.8.2-py3-none-manylinux_2_28_x86_64.whl',
      '4749aa8d7c46c0c194373e97d0dba0b8cee66cd1c4fcea84a91ac37d46f79dc1'
    ],
    suffix: ''
  }
}

const platform = process.argv[2] ?? process.platform
const tools = TOOLS[platform]
if (!tools) throw new Error(`No video tools for ${platform}`)
const target = join(import.meta.dirname, '../video/tools')
const versions = JSON.stringify({ platform, ytDlp: YT_DLP, ffmpeg: FFMPEG })

if ((await readFile(join(target, 'versions.json'), 'utf8').catch(() => '')) === versions) process.exit()

async function download(url, sha256) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(`${url} has the wrong checksum`)
  return data
}

await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
const ytDlp = join(target, `yt-dlp${tools.suffix}`)
const [name, hash] = tools.ytDlp
await writeFile(ytDlp, await download(`https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP}/${name}`, hash))

const unpacked = await mkdtemp(join(tmpdir(), 'rivulet-ffmpeg-'))
const archive = join(unpacked, 'ffmpeg.zip')
await writeFile(archive, await download(`https://files.pythonhosted.org/packages/${tools.ffmpeg[0]}`, tools.ffmpeg[1]))
// Windows has its own tar, which also reads zip files.
if (process.platform === 'win32') execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', unpacked])
else execFileSync('unzip', ['-q', archive, '-d', unpacked])
const binaries = join(unpacked, 'imageio_ffmpeg', 'binaries')
const ffmpeg = (await readdir(binaries)).find((file) => file.startsWith('ffmpeg-'))
await copyFile(join(binaries, ffmpeg), join(target, `ffmpeg${tools.suffix}`))
await rm(unpacked, { recursive: true, force: true })
await chmod(ytDlp, 0o755)
await chmod(join(target, `ffmpeg${tools.suffix}`), 0o755)
await writeFile(join(target, 'versions.json'), versions)
console.log(`Video tools for ${platform}: yt-dlp ${YT_DLP}, FFmpeg from imageio-ffmpeg ${FFMPEG}`)
