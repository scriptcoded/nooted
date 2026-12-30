import { isActivityState, isWorkingState } from './activity.ts'
import { formatLastSeen } from './activity-format.ts'
import type { LimitReason } from './usage.ts'

/** How a project's merged changes reach production. Comes from the project, never assumed. */
export type ReleaseModel = 'github_release' | 'push_to_main'

export interface RequestStatusInput {
  status: string
  activity: {
    state: string
    detail?: string | null
    since?: number
    heartbeatAt?: number
    stale: boolean
    /** While `held`: the limit, when the step is expected to start, and whether an admin let it run anyway. */
    holdReason?: string | null
    holdUntil?: number | null
    runAnyway?: boolean
  } | null
  previewUrl?: string | null
  previewStatus?: 'connecting' | 'ready' | 'unreachable' | null
  /** The current round, or null when it isn't known. */
  round?: number | null
  /** An approved change was merged; false when somebody just marked the request Done, or when it isn't known. */
  merged?: boolean
  /** The last approval ended without a release and nobody has written since, so there is nothing to approve again. */
  releaseFailed?: boolean
  /** What the agent has said that is still open (`currentReply`); left out where only the list needs the state. */
  reply?: { question: string | null; options: unknown[] | null; summary: string | null } | null
  /** Left out when nothing reports deployments. */
  deployment?: { release: ReleaseModel; devLive: boolean; productionLive: boolean }
  now: number
}

export type RequestKind =
  | 'start'
  | 'question'
  | 'working'
  | 'review'
  | 'attention'
  | 'offline'
  | 'held'
  | 'idle'
  | 'approved'
  | 'done'
  | 'dismissed'

/** What the icon says; `turn` is yellow and `alert` red-orange, and nothing else uses those colours. */
export type StatusIcon = 'turn' | 'spinner' | 'alert' | 'wait' | 'check' | null

/** `retry` and `ask_restart` are sent as a comment, which is what makes the agent work again. */
export type RequestAction = 'start' | 'open_preview' | 'retry' | 'ask_restart'

export type RequestGroup = 'needs_you' | 'waiting' | 'agent' | 'in_progress' | 'dev_only' | 'production' | 'done'

export interface RequestStatusView {
  kind: RequestKind
  icon: StatusIcon
  title: string
  text: string
  /** The line under the box: what the actions do, or why one can't be pressed. */
  hint: string
  placeholder: string
  /** The one filled button. */
  main: RequestAction | null
  approve: 'offered' | 'blocked' | 'regardless' | null
  /** For a held request: whether "Run anyway" can still be pressed. Only admins are shown it. */
  runAnyway: 'offered' | 'pressed' | null
  /** The list the request belongs to; null for dismissed requests, which are only found by searching. */
  group: RequestGroup | null
}

export const GROUP_LABELS: Record<RequestGroup, string> = {
  needs_you: 'Needs you',
  waiting: 'Waiting',
  agent: 'Agent working',
  in_progress: 'In progress',
  dev_only: 'On dev only',
  production: 'In production',
  done: 'Done',
}

/** '12 s', '3 min 12 s', '1 h 5 min' */
export function formatRunning(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`
}

const WORKING_TITLES: Record<string, string> = {
  thinking: 'The agent is reading and replying',
  implementing: 'The agent is making the change',
  starting_preview: 'The preview is starting',
  testing: 'The tests are running',
  releasing: 'The change is being merged',
}

const HELD_REASONS: Record<LimitReason, string> = {
  weekly: 'The agent has a weekly limit, and a lot of it is already used, so new work is being spread out.',
  five_hour: 'The agent has a limit that resets every few hours, and a lot of it is already used.',
  go_five_hour: 'The agent has a limit that resets every few hours, and it is nearly used up.',
  go_weekly: 'The agent has a weekly limit, and it is nearly used up.',
  go_monthly: 'The agent has a monthly limit, and it is nearly used up.',
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/**
 * 'around 16:10', 'tomorrow, around 12:00' or 'Wednesday, around 23:00', in the viewer's time zone. The weekly time
 * moves with what else uses the plan, so it is given to the nearest hour.
 */
export function formatHoldTime(until: number, reason: string | null | undefined, now: number): string {
  const d = new Date(reason === 'weekly' ? until + 30 * 60_000 : until)
  if (reason === 'weekly') d.setMinutes(0, 0, 0)
  const time = `around ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)
  // Rounded: a day with a clock change is not 24 hours long.
  const days = Math.round((midnight(d.getTime()) - midnight(now)) / (24 * 3600_000))
  if (days <= 0) return time
  if (days === 1) return `tomorrow, ${time}`
  // Further off, as a monthly limit can be, a weekday says too little.
  if (days > 7) return `on ${d.getDate()} ${MONTHS[d.getMonth()]}, ${time}`
  // A week ahead has today's name.
  return `${days >= 7 ? 'next ' : ''}${WEEKDAYS[d.getDay()]}, ${time}`
}

const APPROVE_HINT = 'Approve runs the tests, merges the change and marks this Done.'

export function requestStatus(input: RequestStatusInput): RequestStatusView {
  const { status, activity, now } = input
  const round = input.round ?? null
  const nth = round ? `round ${round}` : 'the change'
  const next = round ? `round ${round + 1} starts` : 'the agent continues'
  const isNew = status === 'new'
  const base = { hint: '', placeholder: 'Add a comment', main: null, approve: null, runAnyway: null } as const

  if (status === 'dismissed') {
    return { ...base, kind: 'dismissed', icon: null, title: 'Dismissed', text: 'Nobody is working on this.', group: null }
  }
  if (status === 'done') return { ...base, kind: 'done', icon: 'check', ...doneText(input) }

  // Whatever was reported last, nothing is known to be running now.
  if (activity?.stale) {
    const seen = activity.heartbeatAt === undefined ? '' : `Last seen ${formatLastSeen(now - activity.heartbeatAt)}. `
    return {
      ...base,
      kind: 'offline',
      icon: 'alert',
      title: 'Runner not responding',
      text: `${seen}Work continues when it is back.`,
      hint: isNew ? 'You can press Start work now. The agent begins when the runner is back.' : status === 'approved' ? '' : APPROVE_HINT,
      main: isNew ? 'start' : null,
      approve: status === 'in_progress' ? 'offered' : null,
      group: isNew ? 'needs_you' : 'in_progress',
    }
  }

  if (activity?.state === 'needs_attention') {
    const detail = activity.detail && activity.detail !== 'Needs your attention' ? activity.detail : null
    return {
      ...base,
      kind: 'attention',
      icon: 'alert',
      title: detail ? `Needs attention: ${detail[0]!.toLowerCase()}${detail.slice(1)}` : 'Needs attention',
      text: 'The agent has stopped. What went wrong is in the thread below.',
      hint: 'Try again tells the agent to continue. You can also write what it should do.',
      placeholder: 'Or tell the agent what to do',
      main: 'retry',
      approve: status === 'in_progress' ? 'regardless' : null,
      group: 'needs_you',
    }
  }

  if (activity?.state === 'held' && status !== 'approved') {
    const what = isNew ? 'The agent replies' : round ? `Round ${round} starts` : 'The agent continues'
    const paused = activity.holdReason === 'paused'
    const until = activity.holdUntil
    const passed = until == null || until <= now
    const reason = HELD_REASONS[activity.holdReason as LimitReason] ?? ''
    // An earlier round can be approved while a later one waits.
    const approve = status === 'in_progress' && (round ?? 0) > 1 && !!input.previewUrl && !input.releaseFailed
    return {
      ...base,
      kind: 'held',
      icon: 'wait',
      title: paused ? 'Paused' : activity.runAnyway ? 'Starting now' : passed ? 'Waiting, starting soon' : `Waiting until ${formatHoldTime(until, activity.holdReason, now)}`,
      text: paused
        ? `Agent work is paused. ${what} when an admin resumes. You can still comment.`
        : activity.runAnyway
          ? `${what} now.`
          : [`${what} by itself ${passed ? 'soon' : 'then'}.`, reason, 'You can still comment.'].filter(Boolean).join(' '),
      hint: isNew ? 'Only Start work lets the agent change anything.' : approve ? APPROVE_HINT : '',
      placeholder: 'Add something for the agent',
      main: isNew ? 'start' : input.previewUrl && input.previewStatus !== 'connecting' ? 'open_preview' : null,
      approve: approve ? 'offered' : null,
      runAnyway: paused ? null : activity.runAnyway ? 'pressed' : 'offered',
      group: 'waiting',
    }
  }

  if (activity && (activity.state === 'queued' || isWorkingState(activity.state))) {
    const queued = activity.state === 'queued'
    const running = activity.since === undefined ? '' : `for ${formatRunning(now - activity.since)}`
    const lead = round && !isNew ? `Round ${round}` : ''
    const time = running && (queued ? `waiting ${running}` : `running ${running}`)
    const line = [lead, time].filter(Boolean).join(', ')
    return {
      ...base,
      kind: status === 'approved' ? 'approved' : 'working',
      icon: queued ? 'wait' : 'spinner',
      title: queued ? 'Waiting for the agent to be free' : WORKING_TITLES[activity.state]!,
      text: `${line ? `${line[0]!.toUpperCase()}${line.slice(1)}. ` : ''}Nothing for you to do.`,
      hint:
        status === 'in_progress'
          ? `You can approve when the agent is done.${input.previewUrl ? ' The preview may break while it works.' : ''}`
          : isNew
            ? 'Only Start work lets the agent change anything.'
            : '',
      placeholder: 'Add something for the agent',
      main: isNew ? 'start' : null,
      approve: status === 'in_progress' ? 'blocked' : null,
      group: 'agent',
    }
  }

  if (status === 'approved') {
    return {
      ...base,
      kind: 'approved',
      icon: 'wait',
      title: 'Approved',
      text: 'The tests run next. The change is merged if they pass.',
      placeholder: 'Add a comment',
      group: 'in_progress',
    }
  }

  const waiting = activity?.state === 'waiting'
  const reply = input.reply ?? null
  const asked = !!(reply?.question || reply?.options)
  // Never a piece of the reply itself: it is in the thread in full.
  const said = reply ? (reply.question ?? (reply.options ? 'The agent replied. Its question is in the thread below.' : (reply.summary ?? 'The agent replied.'))) : ''
  if (isNew) {
    if (reply && !asked) {
      return {
        ...base,
        kind: 'start',
        icon: 'turn',
        title: 'Your turn: start work, or comment',
        text: said,
        hint: 'Only Start work lets the agent change anything.',
        placeholder: 'Tell the agent what to do',
        main: 'start',
        group: 'needs_you',
      }
    }
    return waiting || asked
      ? {
          ...base,
          kind: 'question',
          icon: 'turn',
          title: 'Your turn: answer the agent',
          text: said,
          hint: 'Only Start work lets the agent change anything. Without an answer, it decides for itself.',
          placeholder: 'Tell the agent what to do',
          main: 'start',
          group: 'needs_you',
        }
      : {
          ...base,
          kind: 'start',
          icon: 'turn',
          title: 'Your turn: start the work',
          text: 'Nothing has been changed yet.',
          hint: 'Only Start work lets the agent change anything.',
          placeholder: 'Tell the agent what to do',
          main: 'start',
          group: 'needs_you',
        }
  }

  if (waiting) {
    const placeholder = `Or say what’s still off, and ${next}`
    const shared = { kind: 'review', placeholder, group: 'needs_you' } as const
    if (input.previewUrl && input.previewStatus === 'unreachable') {
      return {
        ...base,
        ...shared,
        kind: 'attention',
        icon: 'alert',
        title: 'Needs attention: the preview is not responding',
        text: `The change itself is saved, but ${nth} can’t be tried right now.`,
        hint: 'The agent gets the preview going again, as a new round.',
        placeholder: 'Or tell the agent what to do',
        main: 'ask_restart',
        approve: 'regardless',
      }
    }
    if (input.previewUrl && input.previewStatus === 'connecting') {
      return {
        ...base,
        ...shared,
        icon: 'wait',
        title: round ? `Round ${round} is done, the preview is connecting` : 'The preview is connecting',
        text: asked ? said : 'You can open it in a moment.',
        hint: APPROVE_HINT,
        approve: 'offered',
      }
    }
    return {
      ...base,
      ...shared,
      icon: 'turn',
      title: input.previewUrl ? `Your turn: try ${nth}` : `Your turn: review ${nth}`,
      text: [said, input.previewUrl ? '' : 'There is no preview for this request.'].filter(Boolean).join(' '),
      hint: APPROVE_HINT,
      main: input.previewUrl ? 'open_preview' : null,
      approve: 'offered',
    }
  }

  // In progress with nothing reported, for example an agent that works without the runner.
  const label = activity && !isActivityState(activity.state) ? activity.state : null
  return {
    ...base,
    kind: 'idle',
    icon: 'wait',
    title: label ?? 'In progress',
    text: said || 'No agent has reported what it is doing.',
    hint: APPROVE_HINT,
    main: input.previewUrl && input.previewStatus !== 'connecting' ? 'open_preview' : null,
    approve: 'offered',
    group: 'in_progress',
  }
}

function doneText({ deployment: d, merged }: RequestStatusInput): Pick<RequestStatusView, 'title' | 'text' | 'group'> {
  if (!d) return merged ? { title: 'Merged', text: 'The change passed the tests and was merged.', group: 'done' } : { title: 'Done', text: 'Nothing more is planned here.', group: 'done' }
  if (d.productionLive) return { title: 'Live in production', text: 'This request is done.', group: 'production' }
  if (d.release === 'push_to_main') return { title: 'Merged, releasing to production', text: 'It goes live by itself.', group: 'done' }
  return {
    title: d.devLive ? 'Merged and live on dev' : 'Merged',
    text: 'Goes to production with the next GitHub release.',
    group: d.devLive ? 'dev_only' : 'done',
  }
}

/** The facts next to the title, for the parts of the state the status box doesn't say. */
export function previewFact(input: Pick<RequestStatusInput, 'previewUrl' | 'previewStatus' | 'status'>): string | null {
  if (input.status === 'done' || input.status === 'dismissed' || !input.previewUrl) return null
  switch (input.previewStatus) {
    case 'ready':
      return 'Preview running'
    case 'connecting':
      return 'Preview connecting'
    case 'unreachable':
      return 'Preview not responding'
    default:
      return 'Preview not checked'
  }
}

/** A short title from a note: its first sentence without capture numbers. */
export function requestTitle(note: string): string {
  const text = note.replace(/\s*\[\d+\]/g, '').trim().split('\n')[0]!.replace(/\s+/g, ' ')
  const first = /^(.{12,}?[.!?])\s/.exec(text)?.[1] ?? text
  const title = first.replace(/[.,:;]+$/, '').trim()
  if (!title) return 'Request without text'
  return title.length > 110 ? `${title.slice(0, 109).trimEnd()}…` : title
}
