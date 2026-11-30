/** Elapsed time with second precision: '14s', '2m 14s', '1h 5m'. Negative input (clock skew) counts as zero. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  if (total < 60) return `${total}s`
  const m = Math.floor(total / 60)
  if (m < 60) return `${m}m ${total % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

/** Elapsed time without seconds, for states that are not ticking: '<1m', '3m', '1h 5m'. */
export function formatElapsedShort(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

/** How long ago something was, given the age in ms: 'just now', '45s ago', '3m ago', '2h ago', '3d ago'. */
export function formatLastSeen(agoMs: number): string {
  const s = Math.floor(Math.max(0, agoMs) / 1000)
  if (s < 10) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}
