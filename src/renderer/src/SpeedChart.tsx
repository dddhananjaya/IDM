import { useState, type PointerEvent } from 'react'
import { speed } from './format'

export const HISTORY_SECONDS = 60
const WIDTH = 300

/** Speed over the last minute, newest at the right. */
export function SpeedChart({ samples, height = 72, label }: { samples: number[]; height?: number; label: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const peak = Math.max(...samples, 1)
  const offset = HISTORY_SECONDS - samples.length
  const x = (i: number): number => ((i + offset) / (HISTORY_SECONDS - 1)) * WIDTH
  const y = (value: number): number => height - 2 - (value / peak) * (height - 8)
  const points = samples.map((value, i) => `${x(i).toFixed(1)},${y(value).toFixed(1)}`)
  const onMove = (event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    const index = Math.round(((event.clientX - box.left) / box.width) * (HISTORY_SECONDS - 1)) - offset
    setHover(index >= 0 && index < samples.length ? index : null)
  }
  const shown = hover !== null && hover < samples.length ? hover : null
  return (
    <div className="chart" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${WIDTH} ${height}`} style={{ height }} preserveAspectRatio="none" role="img" aria-label={label}>
        <line className="baseline" x1="0" x2={WIDTH} y1={height - 1} y2={height - 1} />
        {points.length > 1 && (
          <>
            <polygon className="area" points={`${x(0)},${height} ${points.join(' ')} ${WIDTH},${height}`} />
            <polyline className="line" points={points.join(' ')} />
          </>
        )}
        {shown !== null && <line className="crosshair" x1={x(shown)} x2={x(shown)} y1="0" y2={height} />}
      </svg>
      {shown !== null && (
        <div className="tooltip" style={{ left: `${Math.min(80, Math.max(20, (x(shown) / WIDTH) * 100))}%` }}>
          <strong>{speed(samples[shown])}</strong> {samples.length - 1 - shown} s ago
        </div>
      )}
    </div>
  )
}
