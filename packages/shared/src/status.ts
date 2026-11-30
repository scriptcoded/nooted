export const FEEDBACK_STATUSES = ['new', 'in_progress', 'approved', 'done', 'dismissed'] as const

export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number]

export function isFeedbackStatus(v: unknown): v is FeedbackStatus {
  return typeof v === 'string' && (FEEDBACK_STATUSES as readonly string[]).includes(v)
}

/** Statuses that can be set by a plain status change (console select, MCP). `approved` is only reachable via the Approve action. */
export const AGENT_STATUSES = ['new', 'in_progress', 'done', 'dismissed'] as const

export type AgentStatus = (typeof AGENT_STATUSES)[number]

export function isAgentStatus(v: unknown): v is AgentStatus {
  return typeof v === 'string' && (AGENT_STATUSES as readonly string[]).includes(v)
}

export const STATUS_LABELS: Record<FeedbackStatus, string> = {
  new: 'New',
  in_progress: 'In progress',
  approved: 'Approved',
  done: 'Done',
  dismissed: 'Dismissed',
}
