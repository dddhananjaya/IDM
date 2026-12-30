import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface TestServer {
  origin: string
  requests: IncomingMessage[]
  /** Highest number of file responses open at the same time. */
  peak: number
  /** Runs before the file response. Return true when it has answered. */
  intercept: ((req: IncomingMessage, res: ServerResponse) => boolean | void) | null
  data: Buffer
  etag: string
  ranges: boolean
  /** Bytes per second per connection; 0 sends at full speed. */
  rate: number
  close(): Promise<void>
}

/** Every byte depends on its position, so a misplaced segment changes the hash. */
export function sampleData(size: number, seed = 1): Buffer {
  const data = Buffer.alloc(size)
  for (let i = 0; i + 4 <= size; i += 4) data.writeUInt32LE(Math.imul(i + seed, 2654435761) >>> 0, i)
  return data
}

export const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

export async function startServer(size: number): Promise<TestServer> {
  let open = 0
  const server = createServer((req, res) => {
    state.requests.push(req)
    if (state.intercept?.(req, res)) return
    open++
    state.peak = Math.max(state.peak, open)
    res.on('close', () => open--)
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
    const valid = !req.headers['if-range'] || req.headers['if-range'] === state.etag
    let body = state.data
    res.setHeader('etag', state.etag)
    if (range && state.ranges && valid) {
      const start = Number(range[1])
      const end = Math.min(range[2] ? Number(range[2]) : state.data.length - 1, state.data.length - 1)
      body = state.data.subarray(start, end + 1)
      res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${state.data.length}`, 'content-length': body.length })
    } else {
      res.writeHead(200, { 'content-length': body.length })
    }
    if (!state.rate) return void res.end(body)
    let sent = 0
    const step = Math.ceil(state.rate / 50)
    const timer = setInterval(() => {
      res.write(body.subarray(sent, (sent += step)))
      if (sent >= body.length) {
        clearInterval(timer)
        res.end()
      }
    }, 20)
    res.on('close', () => clearInterval(timer))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const state: TestServer = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests: [],
    peak: 0,
    intercept: null,
    data: sampleData(size),
    etag: '"v1"',
    ranges: true,
    rate: 0,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
  return state
}
