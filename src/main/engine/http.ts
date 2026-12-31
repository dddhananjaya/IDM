import { rootCertificates, getCACertificates } from 'node:tls'
import { Agent, ProxyAgent, request, type Dispatcher } from 'undici'
import type { ProbeResult, Secrets } from '../../shared/types'
import { FatalError, HttpError } from './errors'
import { pickFilename } from './filename'

const MAX_REDIRECTS = 10

export interface RequestContext {
  url: string
  referer?: string
  userAgent: string
  secrets?: Secrets
  /** Returns the proxy for an address, or null for a direct connection. */
  resolveProxy(url: string): Promise<string | null>
}

export interface OpenResponse {
  url: string
  status: number
  headers: Record<string, string | undefined>
  body: Dispatcher.ResponseData['body']
}

const agents = new Map<string, Dispatcher>()

/** Trusts the Windows certificate store too, as browsers do. */
function trustedCertificates(): string[] {
  try {
    return [...new Set([...rootCertificates, ...getCACertificates('system')])]
  } catch {
    return [...rootCertificates]
  }
}

function dispatcherFor(proxy: string | null): Dispatcher {
  const key = proxy ?? ''
  let agent = agents.get(key)
  if (!agent) {
    // One request per socket: parallel connections are the whole point.
    const options = { headersTimeout: 30_000, bodyTimeout: 30_000, pipelining: 1, allowH2: false }
    const tls = { ca: trustedCertificates(), timeout: 20_000 }
    agent = proxy
      ? new ProxyAgent({ ...options, uri: proxy, requestTls: tls, proxyTls: tls })
      : new Agent({ ...options, connect: tls })
    agents.set(key, agent)
  }
  return agent
}

function buildHeaders(context: RequestContext, sameOrigin: boolean, range?: string, validator?: string): Record<string, string> {
  const headers: Record<string, string> = {}
  if (sameOrigin) {
    const { headers: custom, cookies, username, password } = context.secrets ?? {}
    for (const [name, value] of Object.entries(custom ?? {})) headers[name.toLowerCase()] = value
    if (cookies) headers.cookie = cookies
    if (username) {
      headers.authorization = `Basic ${Buffer.from(`${username}:${password ?? ''}`).toString('base64')}`
    }
  }
  headers['user-agent'] ??= context.userAgent
  headers.accept ??= '*/*'
  // Compressed bytes would make sizes and ranges meaningless.
  headers['accept-encoding'] = 'identity'
  if (context.referer) headers.referer ??= context.referer
  if (range) headers.range = range
  if (range && validator) headers['if-range'] = validator
  return headers
}

function retryAfter(value: string | undefined): number {
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 120) * 1000 : 0
}

/** Sends a GET and follows redirects, keeping credentials on the original origin only. */
export async function open(
  context: RequestContext,
  signal: AbortSignal,
  options: {
    range?: string
    validator?: string
    from?: string
    /** Throws for an address that must not be used, also after a redirect. */
    check?(url: string): void
    /** Asks caches on the way for the newest copy. */
    fresh?: boolean
  } = {}
): Promise<OpenResponse> {
  const origin = new URL(context.url).origin
  let url = options.from ?? context.url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = new URL(url)
    if (!['http:', 'https:'].includes(target.protocol)) {
      throw new FatalError(`Links of type ${target.protocol} are not supported`)
    }
    options.check?.(url)
    const response = await request(target, {
      method: 'GET',
      headers: {
        ...buildHeaders(context, target.origin === origin, options.range, options.validator),
        ...(options.fresh ? { 'cache-control': 'no-cache' } : {})
      },
      dispatcher: dispatcherFor(await context.resolveProxy(url)),
      signal
    })
    const headers = response.headers as Record<string, string | undefined>
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && headers.location) {
      discard(response.body)
      url = new URL(headers.location, url).href
      continue
    }
    if (response.statusCode >= 400) {
      discard(response.body)
      throw new HttpError(response.statusCode, retryAfter(headers['retry-after']))
    }
    return { url, status: response.statusCode, headers, body: response.body }
  }
  throw new FatalError('The link redirects too many times')
}

export function discard(body: OpenResponse['body']): void {
  body.on('error', () => {})
  body.destroy()
}

export interface ProbeDetails extends ProbeResult {
  etag?: string
  lastModified?: string
}

/** Asks for the first byte only, which shows the size, name and range support. */
export async function probe(context: RequestContext, signal: AbortSignal): Promise<ProbeDetails> {
  let response: OpenResponse
  let empty = false
  try {
    response = await open(context, signal, { range: 'bytes=0-0' })
  } catch (error) {
    // An empty file has no first byte, so the range itself is the problem.
    if (!(error instanceof HttpError) || error.status !== 416) throw error
    response = await open(context, signal)
    empty = true
  }
  const { headers, status, url } = response
  discard(response.body)
  const mime = headers['content-type'] ?? ''
  const total = /\/(\d+)\s*$/.exec(headers['content-range'] ?? '')?.[1]
  const encoded = !!headers['content-encoding'] && headers['content-encoding'] !== 'identity'
  const resumable = status === 206 && total !== undefined && !empty && !encoded
  const length = status === 206 ? total : headers['content-length']
  return {
    url,
    filename: pickFilename(url, headers['content-disposition'], mime),
    size: length !== undefined && !encoded ? Number(length) : -1,
    resumable,
    mime,
    etag: headers.etag,
    lastModified: headers['last-modified']
  }
}
