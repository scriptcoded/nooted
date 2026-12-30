// How much of the Claude plan may be used before new agent work waits. Pure: the runner decides with it and the
// console draws with it. Times are epoch milliseconds, usage and marks are percent.

export const HOLD_REASONS = ['five_hour', 'weekly'] as const

/** The limit that holds a step. */
export type HoldReason = (typeof HOLD_REASONS)[number]

export function isHoldReason(v: unknown): v is HoldReason {
  return typeof v === 'string' && (HOLD_REASONS as readonly string[]).includes(v)
}

export interface UsageWindow {
  percent: number
  resetsAt: number
}

/** The plan's usage as last read. A window that isn't there counts as unused. */
export interface Usage {
  readAt: number
  fiveHour: UsageWindow | null
  weekly: UsageWindow | null
}

export interface UsageSettings {
  /** New work waits while 5-hour usage is at or above this. */
  fiveHourMark: number
  /** How far weekly usage may be ahead of the share of the week that has passed. */
  aheadOfPace: number
}

export const DEFAULT_USAGE_SETTINGS: UsageSettings = { fiveHourMark: 60, aheadOfPace: 15 }

export const WEEK_MS = 7 * 24 * 3600_000
/** The weekly mark never goes above this. */
export const WEEKLY_CAP = 95

export interface Hold {
  reason: HoldReason
  /** When the step is expected to start. */
  until: number
}

/** The windows that are open at `now`: a 5-hour window past its reset is gone, a weekly one starts again unused. */
export function currentUsage(usage: Usage, now: number): Usage {
  const { fiveHour, weekly } = usage
  const passed = weekly && weekly.resetsAt <= now ? Math.floor((now - weekly.resetsAt) / WEEK_MS) + 1 : 0
  return {
    readAt: usage.readAt,
    fiveHour: fiveHour && fiveHour.resetsAt > now ? fiveHour : null,
    weekly: weekly && passed ? { percent: 0, resetsAt: weekly.resetsAt + passed * WEEK_MS } : weekly,
  }
}

/** The percent of the week ending at `resetsAt` that has passed. */
export function evenPace(now: number, resetsAt: number): number {
  return Math.min(100, Math.max(0, (100 * (now - (resetsAt - WEEK_MS))) / WEEK_MS))
}

export function weeklyMark(now: number, resetsAt: number, ahead: number): number {
  return Math.min(WEEKLY_CAP, evenPace(now, resetsAt) + ahead)
}

/** What holds a new step at `now`, or null when it may start. With both limits, the one with the later time. */
export function holdFor(usage: Usage | null | undefined, settings: UsageSettings, now: number): Hold | null {
  if (!usage) return null
  const { fiveHour, weekly } = currentUsage(usage, now)
  let hold: Hold | null = null
  if (weekly && weekly.percent >= weeklyMark(now, weekly.resetsAt, settings.aheadOfPace)) {
    const passes = weekly.resetsAt - WEEK_MS + ((weekly.percent - settings.aheadOfPace) / 100) * WEEK_MS
    const until = weekly.percent >= WEEKLY_CAP ? weekly.resetsAt : Math.min(weekly.resetsAt, Math.round(passes))
    hold = { reason: 'weekly', until }
  }
  if (fiveHour && fiveHour.percent >= settings.fiveHourMark && (!hold || fiveHour.resetsAt > hold.until)) {
    hold = { reason: 'five_hour', until: fiveHour.resetsAt }
  }
  return hold
}
