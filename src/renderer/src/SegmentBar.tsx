import type { ItemView } from '../../shared/types'
import { isRunning, percent } from './format'

/** The file from first byte to last, filling in wherever a connection is writing. */
export function SegmentBar({ item, tall = false }: { item: ItemView; tall?: boolean }) {
  const known = item.size > 0
  const share = (value: number): string => `${(value / item.size) * 100}%`
  const classes = ['segments', tall && 'tall', item.status, !known && isRunning(item) && 'unknown'].filter(Boolean).join(' ')
  return (
    <div className={classes} role="progressbar" aria-label={`Progress of ${item.filename}`} aria-valuenow={percent(item) ?? undefined}>
      {item.status === 'completed' ? (
        <span className="fill" style={{ left: 0, width: '100%' }} />
      ) : (
        known &&
        item.segments.map((s) => (
          <span key={s.start}>
            <span className="fill" style={{ left: share(s.start), width: share(s.pos - s.start) }} />
            {tall && s.start > 0 && <span className="edge" style={{ left: share(s.start) }} />}
            {s.active && s.pos < s.end && <span className="head" style={{ left: share(s.pos) }} />}
          </span>
        ))
      )}
    </div>
  )
}
