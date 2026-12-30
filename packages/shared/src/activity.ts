export const ACTIVITY_STATES = ['queued', 'thinking', 'implementing', 'starting_preview', 'testing', 'releasing', 'waiting', 'needs_attention', 'held'] as const

export type ActivityState = (typeof ACTIVITY_STATES)[number]

export function isActivityState(v: unknown): v is ActivityState {
  return typeof v === 'string' && (ACTIVITY_STATES as readonly string[]).includes(v)
}

/** States that mean work is in progress (shown with a spinner). */
export const WORKING_STATES = ['thinking', 'implementing', 'starting_preview', 'testing', 'releasing'] as const

export type WorkingState = (typeof WORKING_STATES)[number]

export function isWorkingState(v: unknown): v is WorkingState {
  return typeof v === 'string' && (WORKING_STATES as readonly string[]).includes(v)
}

export const ACTIVITY_LABELS: Record<ActivityState, string> = {
  queued: 'Queued',
  thinking: 'Thinking',
  implementing: 'Implementing',
  starting_preview: 'Starting the preview',
  testing: 'Running tests',
  releasing: 'Releasing',
  waiting: 'Waiting for you',
  needs_attention: 'Needs attention',
  held: 'Waiting',
}

/** Longest detail line, in characters. */
export const ACTIVITY_DETAIL_MAX = 120

/** An activity with no report for longer than this is stale. */
export const ACTIVITY_STALE_MS = 60_000
