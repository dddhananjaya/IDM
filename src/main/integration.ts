import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddRequest, ProbeResult } from '../shared/types'
import { isDownloadUrl } from '../shared/batch'

const MAX_BODY = 64 * 1024

export interface IntegrationOptions {
  pairingCode(): string
  probe(request: AddRequest): Promise<ProbeResult>
  accept(request: AddRequest): Promise<void>
}

/** What the browser already knows about the download it wants to hand over. */
interface BrowserDownload {
  url?: unknown
  referrer?: unknown
  userAgent?: unknown
  cookies?: unknown
  mime?: unknown
  size?: unknown
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

function authorized(request: IncomingMessage, code: string): boolean {
  // Websites cannot use this server, even if they somehow learn the code.
  if (/^https?:/i.test(request.headers.origin ?? '')) return false
  const given = Buffer.from(String(request.headers['x-pairing-code'] ?? ''))
  const expected = Buffer.from(code)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('Request too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** True when asking again gives the same file, which is not so for forms or one-time links. */
function matches(download: BrowserDownload, result: ProbeResult): boolean {
  const html = (mime: string): boolean => /^text\/html/i.test(mime)
  if (html(result.mime) && !html(text(download.mime) ?? '')) return false
  const size = Number(download.size)
  return !(size > 0 && result.size >= 0 && size !== result.size)
}

export function startIntegration(port: number, options: IntegrationOptions): Promise<Server> {
  const handle = async (request: IncomingMessage): Promise<[number, object]> => {
    if (!authorized(request, options.pairingCode())) return [401, { error: 'Wrong pairing code' }]
    if (request.method === 'GET' && request.url === '/ping') return [200, { ok: true }]
    if (request.method !== 'POST' || request.url !== '/add') return [404, { error: 'Not found' }]
    const download = (await readBody(request)) as BrowserDownload
    const url = text(download?.url)
    if (!url || !isDownloadUrl(url)) return [400, { error: 'Not a download link' }]
    const add: AddRequest = {
      url,
      referer: text(download.referrer),
      userAgent: text(download.userAgent),
      secrets: { cookies: text(download.cookies) }
    }
    try {
      if (!matches(download, await options.probe(add))) return [200, { accepted: false }]
    } catch {
      return [200, { accepted: false }]
    }
    await options.accept(add)
    return [200, { accepted: true }]
  }

  const server = createServer((request, response: ServerResponse) => {
    handle(request)
      .catch((): [number, object] => [400, { error: 'Bad request' }])
      .then(([status, body]) => {
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}
