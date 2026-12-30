// The parts of an agent's reply that the request page shows on their own, apart from the text of the reply.
// The limits are in agent-reply-schema.ts, which only the server and the runner need.

/** One choice the agent offers for its question. */
export interface ReplyOption {
  label: string
  note?: string
  recommended?: boolean
}

/** Stored with an agent's comment, apart from its body. */
export interface ReplyFields {
  title?: string
  question?: string
  options?: ReplyOption[]
  /** One line on what the agent plans, or did. */
  summary?: string
  agent?: string
  model?: string
}

/** What the runner's agent is called; the runner is only the messenger. */
export const CLAUDE_CODE = 'Claude Code'

/** The name a message shows. Comments from before the agent was stored carry the runner's own name. */
export function agentName(label: string, agent?: string | null): string {
  return agent || (label === 'Nooted runner' ? CLAUDE_CODE : label)
}

interface CommentLike {
  id: string
  authorKind: string
  question?: string | null
  options?: ReplyOption[] | null
  summary?: string | null
  createdAt: number
}

/** What the agent has said that is still open. */
export interface CurrentReply {
  /** The comment that holds the question or the options; null without any. */
  askedIn: string | null
  question: string | null
  options: ReplyOption[] | null
  summary: string | null
}

/**
 * The agent's comments since a person last wrote or pressed Start work, taken together: the newest question with its
 * options, and the newest plan line. So a note the runner adds after the agent's reply doesn't hide its question.
 * null when the agent hasn't said anything since. `comments` are oldest first.
 */
export function currentReply(comments: readonly CommentLike[], events: readonly { from: string; to: string; at: number }[] = []): CurrentReply | null {
  const started = events.findLast((e) => e.from === 'new' && e.to === 'in_progress')?.at ?? -Infinity
  const open = comments.slice(comments.findLastIndex((c) => c.authorKind !== 'agent') + 1).filter((c) => c.createdAt > started)
  if (open.length === 0) return null
  const asked = open.findLast((c) => c.question || c.options)
  return {
    askedIn: asked?.id ?? null,
    question: asked?.question ?? null,
    options: asked?.options ?? null,
    summary: open.findLast((c) => c.summary)?.summary ?? null,
  }
}
