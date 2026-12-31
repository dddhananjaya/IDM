import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'

export const FFMPEG = join(import.meta.dirname, '../video/tools', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
const SECONDS = 12
const TYPES: Record<string, string> = { '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.mp4': 'video/mp4' }

const PAGES: Record<string, string> = {
  '/watch/plain': '<title>Mr. Bean: Holiday</title><video src="/files/video.mp4"></video>',
  '/watch/two': '<title>Two clips</title><video src="/files/video.mp4"></video><video src="/files/small.mp4"></video>',
  '/watch/nothing': '<title>Nothing</title><p>No video here</p>',
  '/watch/stream': '<title>Ocean waves</title><video><source src="/hls/{token}/master.m3u8" type="application/x-mpegURL"></video>',
  // Only a real browser finds this one: the player is in a frame and starts after a click.
  '/watch/script': '<title>Mountain sunrise</title><iframe src="/player" width=600 height=400></iframe>',
  '/player': `<button class="big-play" style="width:90px;height:90px">Go</button><script>
    document.querySelector('button').onclick = async () => {
      const token = await (await fetch('/token')).text()
      await fetch(['', 'hls', token, 'master' + '.m3' + 'u8'].join('/'))
    }</script>`
}

export interface VideoSite {
  origin: string
  requests: IncomingMessage[]
  /** How many pieces each link gives before it expires. */
  allowed: number
  expired: number
  /** Milliseconds before each piece of a stream is sent. */
  delay: number
  close(): void
}

/** A small website that plays its videos the way real ones do. */
export async function startVideoSite(): Promise<VideoSite> {
  const folder = mkdtempSync(join(tmpdir(), 'rivulet-site-'))
  const ffmpeg = (...args: string[]): void => void execFileSync(FFMPEG, ['-loglevel', 'error', '-y', ...args], { cwd: folder })
  ffmpeg('-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=10:d=${SECONDS}`, '-f', 'lavfi', '-i', `sine=d=${SECONDS}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a', 'aac', '-shortest', 'video.mp4')
  ffmpeg('-i', 'video.mp4', '-vf', 'scale=640:360', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a', 'copy', 'small.mp4')
  const hls = ['-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod']
  ffmpeg('-i', 'video.mp4', '-an', '-c', 'copy', ...hls, 'high.m3u8')
  ffmpeg('-i', 'small.mp4', '-an', '-c', 'copy', ...hls, 'low.m3u8')
  ffmpeg('-i', 'video.mp4', '-vn', '-c', 'copy', ...hls, 'sound.m3u8')
  writeFileSync(join(folder, 'master.m3u8'), [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",DEFAULT=YES,URI="sound.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2",AUDIO="a"', 'low.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.42c01f,mp4a.40.2",AUDIO="a"', 'high.m3u8', ''
  ].join('\n'))

  let tokens = 0
  const used = new Map<string, number>()
  const server = createServer((req, res) => {
    site.requests.push(req)
    const path = req.url!
    if (PAGES[path]) {
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[path].replace('{token}', () => String(++tokens)))
    }
    if (path === '/token') return void res.end(String(++tokens))
    const match = /^\/(files|hls)(?:\/(\d+))?\/([\w.]+)$/.exec(path)
    if (!match) return void res.writeHead(404).end()
    const [, kind, token, name] = match
    const piece = kind === 'hls' && name.endsWith('.ts')
    if (piece) {
      used.set(token, (used.get(token) ?? 0) + 1)
      if (used.get(token)! > site.allowed) {
        site.expired++
        return void res.writeHead(410).end()
      }
    }
    const data = readFileSync(join(folder, name))
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
    const start = Number(range?.[1] ?? 0)
    const end = range?.[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1
    setTimeout(() => {
      res.writeHead(range ? 206 : 200, {
        'content-type': TYPES[extname(name)],
        'content-length': end - start + 1,
        'accept-ranges': 'bytes',
        ...(range ? { 'content-range': `bytes ${start}-${end}/${data.length}` } : {})
      })
      res.end(req.method === 'HEAD' ? undefined : data.subarray(start, end + 1))
    }, piece ? site.delay : 0)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const site: VideoSite = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests: [],
    allowed: Infinity,
    expired: 0,
    delay: 0,
    close: () => {
      server.closeAllConnections()
      server.close()
      rmSync(folder, { recursive: true, force: true })
    }
  }
  return site
}

/** Checksum of every decoded picture and sound sample, so a gap or repeat of one piece shows. */
export const contentHash = (path: string): string =>
  execFileSync(FFMPEG, ['-loglevel', 'error', '-i', path, '-map', '0', '-f', 'hash', '-'], { encoding: 'utf8' }).trim()
