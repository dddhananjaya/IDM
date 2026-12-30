import type { Segment, SegmentView } from '../../shared/types'

/** Splitting below this costs more in new connections than it gains. */
export const MIN_SPLIT = 512 * 1024

/**
 * Hands out byte ranges to connections. When a connection runs out of work it
 * takes over half of the largest range still in progress, so no connection
 * sits idle while a slow one finishes.
 */
export class SegmentPlan {
  private active = new Set<Segment>()

  constructor(readonly segments: Segment[]) {}

  static fresh(size: number, connections: number): Segment[] {
    const count = Math.max(1, Math.min(connections, Math.floor(size / MIN_SPLIT)))
    const step = Math.floor(size / count)
    return Array.from({ length: count }, (_, i) => ({
      start: i * step,
      end: i === count - 1 ? size : (i + 1) * step,
      pos: i * step
    }))
  }

  claim(): Segment | null {
    const idle = this.segments.find((s) => !this.active.has(s) && s.pos < s.end)
    const segment = idle ?? this.split()
    if (segment) this.active.add(segment)
    return segment
  }

  release(segment: Segment): void {
    this.active.delete(segment)
  }

  private split(): Segment | null {
    let largest: Segment | null = null
    for (const s of this.active) {
      if (!largest || s.end - s.pos > largest.end - largest.pos) largest = s
    }
    if (!largest || largest.end - largest.pos < MIN_SPLIT * 2) return null
    const middle = largest.pos + Math.ceil((largest.end - largest.pos) / 2)
    const tail = { start: middle, end: largest.end, pos: middle }
    largest.end = middle
    this.segments.splice(this.segments.indexOf(largest) + 1, 0, tail)
    return tail
  }

  get activeCount(): number {
    return this.active.size
  }

  get received(): number {
    return this.segments.reduce((sum, s) => sum + s.pos - s.start, 0)
  }

  get finished(): boolean {
    return this.segments.every((s) => s.pos >= s.end)
  }

  view(): SegmentView[] {
    return this.segments.map((s) => ({ ...s, active: this.active.has(s) }))
  }
}
