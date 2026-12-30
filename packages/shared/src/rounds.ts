/** A recorded change of a request's status. */
export interface StatusEvent {
  from: string
  to: string
  by: string
  byKind: 'user' | 'agent'
  at: number
  /** Only for approvals: no working preview existed, so nobody can have tried the change. */
  noPreview?: boolean
}

interface CommentLike {
  authorKind: string
  createdAt: number
}

export type ThreadEntry<C> = { kind: 'comment'; at: number; comment: C } | { kind: 'event'; at: number; event: StatusEvent }

export interface Round<C> {
  n: number
  startedAt: number
  /** When the agent last answered in this round; null while it hasn't. */
  answeredAt: number | null
  /** Oldest first. */
  entries: ThreadEntry<C>[]
}

export interface Thread<C> {
  /** Everything before the work started, oldest first. All of it when no start is recorded. */
  request: ThreadEntry<C>[]
  /** Oldest first; empty when no start is recorded. */
  rounds: Round<C>[]
}

/**
 * Splits a thread into rounds. Round 1 starts when the request is first set to In progress. The next one starts at the
 * first comment by a person after the agent has answered, because that is what makes the agent work again.
 */
export function splitRounds<C extends CommentLike>(comments: readonly C[], events: readonly StatusEvent[]): Thread<C> {
  const start = events.find((e) => e.to === 'in_progress')
  const entries: ThreadEntry<C>[] = [
    ...comments.map((comment) => ({ kind: 'comment' as const, at: comment.createdAt, comment })),
    ...events.map((event) => ({ kind: 'event' as const, at: event.at, event })),
  ]
  // Stable: at the same millisecond a comment stays ahead of the change it came with (an answer, then Start work).
  entries.sort((a, b) => a.at - b.at)

  const request: ThreadEntry<C>[] = []
  const rounds: Round<C>[] = []
  for (const entry of entries) {
    let round = rounds.at(-1)
    const begins = entry.kind === 'event' ? !round && entry.event === start : round?.answeredAt != null && entry.comment.authorKind !== 'agent'
    if (begins) {
      round = { n: rounds.length + 1, startedAt: entry.at, answeredAt: null, entries: [] }
      rounds.push(round)
    }
    if (!round) {
      request.push(entry)
      continue
    }
    round.entries.push(entry)
    if (entry.kind === 'comment' && entry.comment.authorKind === 'agent') round.answeredAt = entry.at
  }
  return { request, rounds }
}
