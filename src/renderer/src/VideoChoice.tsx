import type { FoundVideo, VideoOptions } from '../../shared/types'
import { Field } from './Dialog'
import { length } from './format'

const COMMON_HEIGHTS = [2160, 1440, 1080, 720, 480, 360]
const AUDIO = 'audio'

export const videoOptions = (quality: string): VideoOptions =>
  quality === AUDIO ? { audioOnly: true } : quality ? { height: Number(quality) } : {}

export function QualitySelect({ videos, value, onChange }: { videos: FoundVideo[]; value: string; onChange(value: string): void }) {
  const known = [...new Set(videos.flatMap((v) => v.heights))].sort((a, b) => b - a)
  const heights = known.length ? known : COMMON_HEIGHTS
  const best = known.length ? `Best quality (${known[0]}p)` : 'Best quality'
  return (
    <Field label="Quality">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{best}</option>
        {heights.slice(known.length ? 1 : 0).map((h) => <option key={h} value={h}>{known.length ? `${h}p` : `Up to ${h}p`}</option>)}
        <option value={AUDIO}>Audio only (MP3)</option>
      </select>
    </Field>
  )
}

interface ListProps {
  videos: FoundVideo[]
  picked: number[]
  onPick(picked: number[]): void
}

function facts(video: FoundVideo): string {
  if (video.live) return 'Live now. It can be downloaded after it has ended'
  return [
    video.duration ? length(video.duration) : '',
    video.heights[0] ? `up to ${video.heights[0]}p` : '',
    new URL(video.request.video.page ?? video.request.url).hostname
  ].filter(Boolean).join(', ')
}

export function VideoList({ videos, picked, onPick }: ListProps) {
  const free = videos.flatMap((video, i) => (video.live ? [] : [i]))
  const all = free.length > 0 && free.every((i) => picked.includes(i))
  return (
    <div className="videos" role="group" aria-label="Videos found">
      {videos.length > 1 && (
        <div className="found">
          <strong>{videos.length} videos found</strong>
          <button type="button" className="link" onClick={() => onPick(all ? [] : free)}>{all ? 'Clear' : 'Select all'}</button>
        </div>
      )}
      <ul>
        {videos.map((video, i) => (
          <li key={i}>
            <label className="check">
              {videos.length > 1 && (
                <input
                  type="checkbox"
                  disabled={video.live}
                  checked={picked.includes(i)}
                  onChange={(e) => onPick(e.target.checked ? [...picked, i].sort((a, b) => a - b) : picked.filter((p) => p !== i))}
                />
              )}
              <span className="wrap"><strong>{video.title}</strong><small>{facts(video)}</small></span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}
