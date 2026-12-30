import type { Schedule } from '../../shared/types'

function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

/** Whether queued downloads may run now. A window may cross midnight. */
export function isScheduleOpen(schedule: Schedule, now = new Date()): boolean {
  if (!schedule.enabled) return true
  const start = minutes(schedule.start)
  const stop = minutes(schedule.stop)
  const current = now.getHours() * 60 + now.getMinutes()
  const today = now.getDay()
  const yesterday = (today + 6) % 7
  if (start < stop) return schedule.days.includes(today) && current >= start && current < stop
  return (
    (schedule.days.includes(today) && current >= start) ||
    (schedule.days.includes(yesterday) && current < stop)
  )
}
