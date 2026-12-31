import type { ItemView } from '../../shared/types'

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function bytes(value: number): string {
  if (value < 0) return 'Unknown size'
  const power = Math.min(UNITS.length - 1, value > 0 ? Math.floor(Math.log(value) / Math.log(1024)) : 0)
  const scaled = value / 1024 ** power
  return `${scaled.toFixed(power === 0 || scaled >= 100 ? 0 : 1)} ${UNITS[power]}`
}

export const speed = (value: number): string => `${bytes(value)}/s`

export function duration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return ''
  const total = Math.ceil(seconds)
  if (total < 60) return `${total} s left`
  if (total < 3600) return `${Math.floor(total / 60)} min ${total % 60} s left`
  if (total < 86_400) return `${Math.floor(total / 3600)} h ${Math.floor((total % 3600) / 60)} min left`
  return `${Math.floor(total / 86_400)} d ${Math.floor((total % 86_400) / 3600)} h left`
}

/** Length of a video, such as 1:02:09. */
export function length(seconds: number): string {
  const total = Math.round(seconds)
  const parts = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
  if (!parts[0]) parts.shift()
  return parts.map((part, i) => (i ? String(part).padStart(2, '0') : part)).join(':')
}

export const dateTime = (time: number): string =>
  new Date(time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

export function percent(item: ItemView): number | null {
  if (item.status === 'completed') return 100
  return item.size > 0 ? Math.floor((item.received / item.size) * 100) : null
}

export function statusText(item: ItemView, scheduleOpen: boolean): string {
  switch (item.status) {
    case 'connecting':
      return 'Connecting'
    case 'downloading':
      return duration(item.eta) || 'Downloading'
    case 'verifying':
      return 'Checking the checksum'
    case 'finishing':
      return 'Putting the file together'
    case 'paused':
      return 'Paused'
    case 'completed':
      return 'Complete'
    case 'error':
      return item.error ?? 'Failed'
    case 'queued':
      if (item.startAt && item.startAt > Date.now()) return `Starts ${dateTime(item.startAt)}`
      return !scheduleOpen && !item.forced ? 'Waiting for the schedule' : 'Waiting in the queue'
  }
}

export const isRunning = (item: ItemView): boolean => ['connecting', 'downloading', 'verifying', 'finishing'].includes(item.status)
