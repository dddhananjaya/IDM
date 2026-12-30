import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { expandPattern, parseUrls } from '../../src/shared/batch'
import { categorize, parseContentDisposition, pickFilename, sanitizeFilename, uniqueName } from '../../src/main/engine/filename'
import { RateLimiter } from '../../src/main/engine/limiter'
import { isScheduleOpen } from '../../src/main/engine/schedule'
import { MIN_SPLIT, SegmentPlan } from '../../src/main/engine/segments'
import { defaultSettings, normalizeSettings } from '../../src/main/engine/settings'

describe('file names', () => {
  it('reads Content-Disposition in its common forms', () => {
    expect(parseContentDisposition('attachment; filename="a b.zip"')).toBe('a b.zip')
    expect(parseContentDisposition('attachment; filename=plain.zip; size=3')).toBe('plain.zip')
    expect(parseContentDisposition(`attachment; filename="x.zip"; filename*=UTF-8''na%C3%AFve.zip`)).toBe('naïve.zip')
    expect(parseContentDisposition(`attachment; filename="${Buffer.from('සිංහල.pdf').toString('latin1')}"`)).toBe('සිංහල.pdf')
    expect(parseContentDisposition('inline')).toBeNull()
  })

  it('never lets a name leave its folder or break Windows rules', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd')
    expect(sanitizeFilename('..\\..\\evil.exe')).toBe('evil.exe')
    expect(sanitizeFilename('file.txt:stream')).toBe('file.txt_stream')
    expect(sanitizeFilename('CON.txt')).toBe('_CON.txt')
    expect(sanitizeFilename('trailing. . ')).toBe('trailing')
    expect(sanitizeFilename('..')).toBe('download')
    expect(sanitizeFilename('photo\u202egpj.exe')).toBe('photo_gpj.exe')
    expect(sanitizeFilename('a'.repeat(400) + '.zip')).toHaveLength(200)
  })

  it('falls back to the address and the content type', () => {
    expect(pickFilename('https://x.test/dir/file%20one.zip?sig=1')).toBe('file one.zip')
    expect(pickFilename('https://x.test/get', undefined, 'application/pdf; charset=x')).toBe('get.pdf')
    expect(pickFilename('https://x.test/')).toBe('download')
  })

  it('numbers duplicates before the whole extension', () => {
    const taken = new Set(['a.tar.gz', 'a (1).tar.gz', '.env'].map((n) => join('/d', n)))
    expect(uniqueName('/d', 'a.tar.gz', (p) => taken.has(p))).toBe('a (2).tar.gz')
    expect(uniqueName('/d', '.env', (p) => taken.has(p))).toBe('.env (1)')
  })

  it('sorts by extension', () => {
    const { categories } = defaultSettings('/d')
    expect(categorize('Movie.MKV', categories)).toBe('Video')
    expect(categorize('noext', categories)).toBe('Other')
  })
})

describe('batch links', () => {
  it('expands ranges and keeps zero padding', () => {
    expect(expandPattern('http://x/[08-10].jpg')).toEqual(['http://x/08.jpg', 'http://x/09.jpg', 'http://x/10.jpg'])
    expect(expandPattern('http://x/[1-99999].jpg')).toHaveLength(1)
  })
  it('drops blanks, duplicates and other schemes', () => {
    expect(parseUrls('http://x/a\n\nhttp://x/a\njavascript:alert(1)\nfile:///c:/x\nhello')).toEqual(['http://x/a'])
  })
})

describe('schedule', () => {
  const at = (day: number, time: string): Date => new Date(`2026-03-0${day + 1}T${time}:00`) // 1 March 2026 is a Sunday
  it('handles a window that crosses midnight', () => {
    const schedule = { enabled: true, start: '23:00', stop: '07:00', days: [1] }
    expect(isScheduleOpen(schedule, at(1, '22:59'))).toBe(false)
    expect(isScheduleOpen(schedule, at(1, '23:00'))).toBe(true)
    expect(isScheduleOpen(schedule, at(2, '06:59'))).toBe(true)
    expect(isScheduleOpen(schedule, at(2, '07:00'))).toBe(false)
    expect(isScheduleOpen(schedule, at(1, '06:00'))).toBe(false)
  })
  it('is always open when disabled', () => {
    expect(isScheduleOpen({ enabled: false, start: '01:00', stop: '02:00', days: [] }, at(1, '12:00'))).toBe(true)
  })
})

describe('segments', () => {
  it('covers the file exactly and splits the largest range for an idle connection', () => {
    const plan = new SegmentPlan(SegmentPlan.fresh(10 * MIN_SPLIT + 7, 2))
    const first = plan.claim()!
    plan.claim()
    first.pos = first.end
    plan.release(first)
    const stolen = plan.claim()!
    expect(stolen.start).toBeGreaterThan(first.end)
    const sorted = [...plan.segments].sort((a, b) => a.start - b.start)
    expect(sorted[0].start).toBe(0)
    expect(sorted.at(-1)!.end).toBe(10 * MIN_SPLIT + 7)
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].start).toBe(sorted[i - 1].end)
  })
  it('does not split small remainders', () => {
    const plan = new SegmentPlan(SegmentPlan.fresh(MIN_SPLIT, 8))
    expect(plan.claim()).not.toBeNull()
    expect(plan.claim()).toBeNull()
  })
})

describe('rate limiter', () => {
  it('holds the average rate and releases waiters when the limit is lifted', async () => {
    const { signal } = new AbortController()
    const limiter = new RateLimiter(100_000)
    const started = performance.now()
    for (let i = 0; i < 5; i++) await limiter.take(10_000, signal)
    const elapsed = performance.now() - started
    expect(elapsed).toBeGreaterThan(330)
    expect(elapsed).toBeLessThan(900)
    limiter.setRate(10)
    const waiting = Promise.all([limiter.take(1000, signal), limiter.take(1000, signal)])
    limiter.setRate(0)
    await waiting
  })
  it('lets go of an aborted connection', async () => {
    const controller = new AbortController()
    const limiter = new RateLimiter(1)
    await limiter.take(1000, controller.signal)
    const blocked = limiter.take(1000, controller.signal)
    controller.abort()
    await blocked
  })
})

it('normalizes settings from disk', () => {
  const defaults = defaultSettings('/d')
  const settings = normalizeSettings(
    { maxConcurrent: 999, connections: NaN, schedule: { enabled: true, start: '99:00', stop: '05:30', days: [1] } },
    defaults
  )
  expect(settings).toMatchObject({ maxConcurrent: 20, connections: 8, downloadDirectory: '/d' })
  expect(settings.schedule).toEqual({ enabled: true, start: '23:00', stop: '05:30', days: [1] })
})
