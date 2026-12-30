import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemView, Settings, Status } from '../../src/shared/types'
import { Manager, type ManagerOptions } from '../../src/main/engine/manager'
import { defaultSettings } from '../../src/main/engine/settings'
import { JsonStore } from '../../src/main/engine/store'
import { sampleData, sha256, startServer, type TestServer } from '../server'

const MB = 1024 * 1024
let server: TestServer
let directory: string
let managers: Manager[]

beforeEach(async () => {
  server = await startServer(8 * MB)
  directory = await mkdtemp(join(tmpdir(), 'rivulet-'))
  managers = []
})

afterEach(async () => {
  await Promise.all(managers.map((m) => m.close()))
  await server.close()
  await rm(directory, { recursive: true, force: true })
})

async function create(settings: Partial<Settings> = {}, options: Partial<ManagerOptions> = {}): Promise<Manager> {
  const manager = new Manager({
    store: new JsonStore(join(directory, 'state', 'downloads.json')),
    settings: { ...defaultSettings(directory), useCategoryFolders: false, proxyMode: 'none', ...settings },
    ...options
  })
  managers.push(manager)
  await manager.start()
  return manager
}

const view = (manager: Manager, id: string): ItemView => manager.views().find((v) => v.id === id)!

const until = (check: () => boolean): Promise<void> =>
  vi.waitFor(() => { if (!check()) throw new Error('Timed out') }, { timeout: 15_000, interval: 10 })

async function reach(manager: Manager, id: string, status: Status): Promise<ItemView> {
  await vi.waitFor(() => expect(view(manager, id)).toMatchObject({ status }), { timeout: 15_000, interval: 10 })
  return view(manager, id)
}

async function expectFile(name: string, data = server.data): Promise<void> {
  expect(sha256(await readFile(join(directory, name)))).toBe(sha256(data))
}

describe('downloading', () => {
  it('uses several connections and assembles the exact file', async () => {
    server.rate = 4 * MB
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin`, connections: 6 })
    await reach(manager, id, 'completed')
    expect(server.peak).toBeGreaterThanOrEqual(6)
    await expectFile('file.bin')
    expect(existsSync(join(directory, 'file.bin.part'))).toBe(false)
  })

  it('gives idle connections half of the slowest range', async () => {
    server.rate = 1 * MB
    server.intercept = (req) => {
      // Everything except the first range is instant.
      server.rate = /bytes=0-(?!0$)/.test(req.headers.range ?? '') ? 1 * MB : 0
    }
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin`, connections: 2 })
    const item = await reach(manager, id, 'completed')
    expect(item.segments.length).toBeGreaterThan(2)
    await expectFile('file.bin')
  })

  it('falls back to one connection when the server has no range support', async () => {
    server.ranges = false
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin` })
    const item = await reach(manager, id, 'completed')
    expect(item.resumable).toBe(false)
    await expectFile('file.bin')
  })

  it('handles unknown sizes and empty files', async () => {
    server.intercept = (req, res) => {
      if (req.url === '/empty.txt') {
        if (req.headers.range) res.writeHead(416).end()
        else res.writeHead(200, { 'content-length': 0 }).end()
      } else {
        res.write('hello ')
        res.end('world')
      }
      return true
    }
    const manager = await create()
    const chunked = await manager.add({ url: `${server.origin}/chunked.txt` })
    const empty = await manager.add({ url: `${server.origin}/empty.txt` })
    expect((await reach(manager, chunked, 'completed')).size).toBe(11)
    await reach(manager, empty, 'completed')
    expect(await readFile(join(directory, 'chunked.txt'), 'utf8')).toBe('hello world')
    expect(await readFile(join(directory, 'empty.txt'), 'utf8')).toBe('')
  })

  it('never overwrites a file that already exists', async () => {
    await writeFile(join(directory, 'file.bin'), 'mine')
    const manager = await create()
    const ids = await Promise.all([1, 2].map(() => manager.add({ url: `${server.origin}/file.bin` })))
    for (const id of ids) await reach(manager, id, 'completed')
    expect(await readFile(join(directory, 'file.bin'), 'utf8')).toBe('mine')
    await expectFile('file (1).bin')
    await expectFile('file (2).bin')
  })
})

describe('pausing and resuming', () => {
  it('continues where it stopped', async () => {
    server.rate = 2 * MB
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin`, connections: 4 })
    await until(() => view(manager, id).received > 2 * MB)
    await manager.pause(id)
    const paused = view(manager, id)
    expect(paused.status).toBe('paused')
    server.requests = []
    server.rate = 0
    manager.resume(id)
    await reach(manager, id, 'completed')
    const starts = server.requests.map((r) => Number(/=(\d+)-/.exec(r.headers.range!)![1]))
    expect(starts.filter((s) => s > 0).length).toBeGreaterThanOrEqual(3)
    expect(starts.slice(1)).not.toContain(0)
    await expectFile('file.bin')
  })

  it('carries on after the app restarts', async () => {
    server.rate = 2 * MB
    const first = await create()
    const id = await first.add({ url: `${server.origin}/file.bin`, connections: 4 })
    await until(() => view(first, id).received > MB)
    await first.close()
    server.rate = 0
    server.requests = []
    const second = await create()
    await reach(second, id, 'completed')
    expect(server.requests.slice(1).some((r) => r.headers.range?.startsWith('bytes=0-'))).toBe(false)
    await expectFile('file.bin')
  })

  it('refuses to mix two versions of a file, and restarts cleanly', async () => {
    server.rate = 2 * MB
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin` })
    await until(() => view(manager, id).received > MB)
    await manager.pause(id)
    server.data = sampleData(8 * MB, 99)
    server.etag = '"v2"'
    server.rate = 0
    manager.resume(id)
    expect((await reach(manager, id, 'error')).error).toMatch(/changed on the server/)
    await manager.restart(id)
    await reach(manager, id, 'completed')
    await expectFile('file.bin')
  })

  it('keeps the received bytes when the link is replaced', async () => {
    server.rate = 2 * MB
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin?sig=old` })
    await until(() => view(manager, id).received > 2 * MB)
    server.rate = 0
    server.intercept = (req, res) => {
      if (!req.url!.includes('old')) return false
      res.writeHead(403).end()
      return true
    }
    await manager.pause(id)
    manager.resume(id)
    expect((await reach(manager, id, 'error')).error).toMatch(/403/)
    server.requests = []
    await manager.patch(id, { url: `${server.origin}/file.bin?sig=new` })
    await reach(manager, id, 'completed')
    expect(server.requests.slice(1).some((r) => r.headers.range?.startsWith('bytes=0-'))).toBe(false)
    await expectFile('file.bin')
  })
})

describe('trouble on the way', () => {
  it('retries dropped connections', async () => {
    let drops = 0
    server.intercept = (req, res) => {
      if (req.headers.range === 'bytes=0-0' || drops >= 3) return false
      drops++
      res.writeHead(206, { 'content-range': `${req.headers.range!.replace('=', ' ')}/${server.data.length}` })
      res.write(server.data.subarray(0, 0))
      setTimeout(() => res.destroy(), 20)
      return true
    }
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin`, connections: 2 })
    await reach(manager, id, 'completed')
    expect(drops).toBe(3)
    await expectFile('file.bin')
  })

  it('finishes with fewer connections when the server caps them', async () => {
    server.rate = 4 * MB
    let open = 0
    server.intercept = (_req, res) => {
      if (open >= 2) {
        res.writeHead(503).end()
        return true
      }
      open++
      res.on('close', () => open--)
      return false
    }
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin`, connections: 8 })
    await reach(manager, id, 'completed')
    await expectFile('file.bin')
  })

  it('reports a missing file without retrying', async () => {
    server.intercept = (_req, res) => !!res.writeHead(404).end()
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin` })
    expect((await reach(manager, id, 'error')).error).toMatch(/404/)
    expect(server.requests).toHaveLength(1)
  })

  it('checks the checksum before giving the file its name', async () => {
    const manager = await create()
    const url = `${server.origin}/file.bin`
    const good = await manager.add({ url, checksum: { algorithm: 'sha256', expected: sha256(server.data).toUpperCase() } })
    expect((await reach(manager, good, 'completed')).checksumOk).toBe(true)
    const bad = await manager.add({ url, filename: 'bad.bin', checksum: { algorithm: 'md5', expected: '0'.repeat(32) } })
    expect((await reach(manager, bad, 'error')).error).toMatch(/checksum/)
    expect(existsSync(join(directory, 'bad.bin'))).toBe(false)
  })
})

describe('credentials', () => {
  it('sends them to the original site only, also after a redirect', async () => {
    const other = await startServer(MB)
    try {
      server.intercept = (_req, res) => !!res.writeHead(302, { location: `${other.origin}/real.bin` }).end()
      const manager = await create()
      const id = await manager.add({
        url: `${server.origin}/go`,
        secrets: { username: 'u', password: 'p', cookies: 'sid=1', headers: { 'X-Token': 't' } }
      })
      expect((await reach(manager, id, 'completed')).filename).toBe('real.bin')
      expect(server.requests[0].headers).toMatchObject({ authorization: 'Basic dTpw', cookie: 'sid=1', 'x-token': 't' })
      for (const { headers } of other.requests) {
        expect(headers.authorization ?? headers.cookie ?? headers['x-token']).toBeUndefined()
      }
    } finally {
      await other.close()
    }
  })

  it('stores them only in sealed form', async () => {
    const manager = await create({}, { seal: (t) => Buffer.from(t).toString('base64') })
    await manager.add({ url: `${server.origin}/file.bin`, autoStart: false, secrets: { password: 'hunter2', username: 'u' } })
    const text = await readFile(join(directory, 'state', 'downloads.json'), 'utf8')
    expect(text).not.toContain('hunter2')
    expect(text).toContain('sealed')
  })
})

describe('queue', () => {
  it('runs no more downloads at once than allowed', async () => {
    server.rate = 8 * MB
    const manager = await create({ maxConcurrent: 1 })
    const ids = await Promise.all(['a', 'b', 'c'].map((n) => manager.add({ url: `${server.origin}/${n}.bin`, connections: 1 })))
    let most = 0
    manager.on('change', () => (most = Math.max(most, manager.activeCount)))
    for (const id of ids) await reach(manager, id, 'completed')
    expect(most).toBe(1)
  })

  it('waits for the schedule unless started by hand', async () => {
    let now = new Date('2026-03-01T12:00:00')
    const schedule = { enabled: true, start: '23:00', stop: '07:00', days: [0] }
    const manager = await create({ schedule }, { now: () => now })
    const waiting = await manager.add({ url: `${server.origin}/a.bin` })
    const forced = await manager.add({ url: `${server.origin}/b.bin` })
    manager.resume(forced)
    await reach(manager, forced, 'completed')
    expect(view(manager, waiting).status).toBe('queued')
    now = new Date('2026-03-01T23:30:00')
    await reach(manager, waiting, 'completed')
  })

  it('returns running downloads to the queue when the window closes', async () => {
    server.rate = MB
    let now = new Date('2026-03-01T23:30:00')
    const manager = await create({ schedule: { enabled: true, start: '23:00', stop: '07:00', days: [0] } }, { now: () => now })
    const id = await manager.add({ url: `${server.origin}/a.bin`, connections: 2 })
    await until(() => view(manager, id).received > 0)
    now = new Date('2026-03-02T08:00:00')
    await reach(manager, id, 'queued')
    expect(view(manager, id).received).toBeGreaterThan(0)
  })

  it('keeps all connections together under the global limit', async () => {
    server.data = sampleData(2 * MB)
    const manager = await create({ speedLimitEnabled: true, speedLimit: MB })
    const started = performance.now()
    const id = await manager.add({ url: `${server.origin}/file.bin`, connections: 4 })
    await reach(manager, id, 'completed')
    const seconds = (performance.now() - started) / 1000
    expect(seconds).toBeGreaterThan(1.6)
    expect(seconds).toBeLessThan(3.5)
  })

  it('deletes the partial file when a download is removed', async () => {
    server.rate = MB
    const manager = await create()
    const id = await manager.add({ url: `${server.origin}/file.bin` })
    await until(() => view(manager, id).received > 0)
    await manager.remove(id, false)
    expect(existsSync(join(directory, 'file.bin.part'))).toBe(false)
    expect(manager.views()).toHaveLength(0)
  })
})
