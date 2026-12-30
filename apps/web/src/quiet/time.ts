const DAY = 24 * 3600_000

/** '22:31', or with the date when it isn't today: 'Dec 29, 22:31'. */
export function when(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString(undefined, { timeStyle: 'short' })
  if (d.toDateString() === new Date(now).toDateString()) return time
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`
}

/** '22:31 to 22:39'; the end leaves out a date it shares with the start. */
export function span(from: number, to: number): string {
  const a = when(from)
  if (when(to) === a) return a
  const sameDay = new Date(from).toDateString() === new Date(to).toDateString()
  return `${a} to ${sameDay ? new Date(to).toLocaleTimeString(undefined, { timeStyle: 'short' }) : when(to)}`
}

/** 'now', '5m', '2h', '3d' */
export function shortAge(ms: number, now: number): string {
  const age = Math.max(0, now - ms)
  if (age < 60_000) return 'now'
  if (age < 3600_000) return `${Math.floor(age / 60_000)}m`
  if (age < DAY) return `${Math.floor(age / 3600_000)}h`
  return `${Math.floor(age / DAY)}d`
}
