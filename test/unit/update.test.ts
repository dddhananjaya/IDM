import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compareVersions, parseRelease, Updater } from '../../src/main/engine/update'
import type { UpdateState } from '../../src/shared/types'
import { sha256, startServer, type TestServer } from '../server'

const SITE = 'https://site.test/rivulet/update.json'
const HASH = 'a'.repeat(64)
const manifest = (extra: object = {}): string => JSON.stringify({ version: '1.2.0', file: 'Setup.exe', sha256: HASH, ...extra })

describe('update information', () => {
  it('orders versions by number', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('0.5.0', '1.0.0')).toBeLessThan(0)
  })
  it('finds the installer next to update.json, also after an edit in Notepad', () => {
    expect(parseRelease(`\uFEFF${manifest()}`, SITE)).toEqual({
      version: '1.2.0', url: 'https://site.test/rivulet/Setup.exe', sha256: HASH, notes: ''
    })
  })
  it('refuses incomplete, damaged and insecure information', () => {
    for (const text of ['<html>Not found</html>', 'null', manifest({ sha256: 'x' }), manifest({ version: '../1' }), manifest({ file: '' })]) {
      expect(() => parseRelease(text, SITE)).toThrow(/missing or damaged/)
    }
    expect(() => parseRelease(manifest({ file: 'http://site.test/Setup.exe' }), SITE)).toThrow(/https/)
  })
})

describe('updater', () => {
  let server: TestServer
  let directory: string
  let states: UpdateState[]
  let installed: string[]
  let published: string
  let extra: { status?: number; location?: string }

  const updater = (currentVersion = '1.0.0'): Updater =>
    new Updater({
      manifestUrl: `${server.origin}/update.json`,
      currentVersion,
      directory,
      resolveProxy: async () => null,
      onChange: (state) => states.push(state),
      install: (path) => installed.push(path)
    })

  beforeEach(async () => {
    server = await startServer(3 * 1024 * 1024)
    directory = await mkdtemp(join(tmpdir(), 'rivulet-update-'))
    states = []
    installed = []
    extra = {}
    published = manifest({ sha256: sha256(server.data), notes: 'Better.' })
    server.intercept = (req, res) => {
      if (req.url !== '/update.json') return false
      res.writeHead(extra.status ?? 200, extra.location ? { location: extra.location } : {}).end(published)
      return true
    }
  })
  afterEach(async () => {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  })

  it('downloads a newer version, checks it and hands it to the installer', async () => {
    const update = updater()
    expect(await update.check()).toMatchObject({ phase: 'available', version: '1.2.0', notes: 'Better.' })
    await update.install()
    expect(update.state.phase).toBe('installing')
    expect(installed).toEqual([join(directory, 'Rivulet-Setup-1.2.0.exe')])
    expect(sha256(await readFile(installed[0]))).toBe(sha256(server.data))
  })

  it('stays quiet when this version is the newest or newer', async () => {
    expect((await updater('1.2.0').check()).phase).toBe('current')
    const update = updater('2.0.0')
    expect((await update.check()).phase).toBe('current')
    await update.install()
    expect(installed).toEqual([])
  })

  it('never runs an installer with the wrong checksum, and recovers once the website is right', async () => {
    const right = published
    published = manifest()
    const update = updater()
    await update.check()
    await update.install()
    expect(update.state).toMatchObject({ phase: 'available', error: expect.stringMatching(/checksum/) })
    expect(installed).toEqual([])
    published = right
    await update.check()
    await update.install()
    expect(installed).toHaveLength(1)
  })

  it('carries on after a cancel instead of starting over', async () => {
    server.rate = 512 * 1024
    const update = updater()
    await update.check()
    const first = update.install()
    await expect.poll(() => update.state.percent, { timeout: 10_000 }).toBeGreaterThan(10)
    update.stop()
    await first
    expect(update.state.phase).toBe('available')
    server.rate = 0
    server.requests = []
    await update.install()
    expect(installed).toHaveLength(1)
    const starts = server.requests.slice(1).map((r) => r.headers.range)
    expect(starts).not.toContain('bytes=0-3145727')
    expect(starts.some((range) => range?.startsWith('bytes=0-'))).toBe(false)
  })

  it('reports a failed check only when the user asked, and refuses an insecure redirect', async () => {
    extra = { status: 404 }
    expect((await updater().check(true)).error).toBe('')
    expect((await updater().check()).error).toMatch(/404/)
    extra = { status: 302, location: 'http://localhost:1/update.json' }
    expect((await updater().check()).error).toMatch(/https/)
  })
})
