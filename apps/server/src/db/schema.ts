import type { Generated } from 'kysely'

// Timestamps are INTEGER epoch milliseconds; booleans are INTEGER 0/1.

export interface UsersTable {
  id: string
  issuer: string
  subject: string
  email: string
  email_verified: number
  name: string
  created_at: number
}

export interface SessionsTable {
  id_hash: string
  user_id: string
  expires_at: number
  created_at: number
}

export interface LoginAttemptsTable {
  id: string
  state: string
  code_verifier: string
  nonce: string
  return_to: string
  expires_at: number
}

export interface ProjectsTable {
  id: string
  name: string
  public_key: string
  retention_days: number | null
  created_at: number
  // Migration 014: 'sonnet' | 'opus'.
  triage_model: Generated<string>
  work_model: Generated<string>
  // Migration 015: 'claude' | 'opencode_go', and the models on Go.
  provider: Generated<string>
  go_triage_model: Generated<string>
  go_work_model: Generated<string>
}

export interface ProjectOriginsTable {
  project_id: string
  origin: string
}

export interface ProjectMembersTable {
  project_id: string
  email_lower: string
  user_id: string | null
}

export interface UploadTokensTable {
  id: string
  hash: string
  user_id: string
  project_id: string
  expires_at: number
  revoked_at: number | null
  created_at: number
  // Preview tokens (migration 008): tied to one request and one origin. Ordinary upload tokens leave both null.
  item_id: Generated<string | null>
  audience_origin: Generated<string | null>
  report_count: Generated<number>
}

export interface FeedbackItemsTable {
  id: string
  project_id: string
  client_report_id: string
  reporter_id: string
  note: string
  url: string
  captured_at: number
  status: Generated<string>
  release: string | null
  blob_key: string // SUPERSEDED by the original report comment's report_blob_key (same value); kept because SQLite columns are not dropped
  capture_count: Generated<number> // SUPERSEDED as a source of truth by the original report comment's capture_count; kept as the list summary
  created_at: number
  updated_at: Generated<number> // activity clock; the migration backfills it from created_at, ingest sets it explicitly
  preview_url: string | null
  preview_status: string | null // migration 009: 'connecting' | 'ready' | 'unreachable'; null without a link or when unknown
  approved_by: string | null // user id; no FK so deleting a user does not touch the record
  approved_at: number | null
  claude_at: Generated<number | null> // migration 015: an admin continued the request with Claude
  title: Generated<string | null> // the agent's title for the request (migration 016)
}

/** The runner's current activity on an item. Not request activity: never touches feedback_items. */
export interface StatusEventsTable {
  id: Generated<number>
  item_id: string
  from_status: string
  to_status: string
  actor_kind: string // 'user' | 'agent'
  actor_label: string
  no_preview: Generated<number>
  created_at: number
}

export interface AgentActivityTable {
  item_id: string
  state: string
  detail: string | null
  since: number
  heartbeat_at: number
  // Migration 012: set while the state is 'held'.
  hold_reason: Generated<string | null>
  hold_until: Generated<number | null>
  run_anyway_at: Generated<number | null> // an admin's pass for the held step
}

export interface ProjectAgentTable {
  project_id: string
  five_hour_mark: number
  ahead_of_pace: number
  usage: string | null // JSON of the plan's usage; null while unknown
  go: Generated<string | null> // migration 015: JSON of the runner's Go key state and Go's usage
}

/** Who paused agent work and when (migration 014). No row while it isn't paused. */
export interface AgentPauseTable {
  id: number // always 1
  paused_by: string
  paused_at: number
}

/** Where a released request's merge is running (migration 013). */
export interface DeploymentsTable {
  item_id: string
  merge_commit: string
  merged_at: number
  release: string | null // 'github_release' | 'push_to_main'; null until first reported
  dev_live: Generated<number>
  dev_live_at: number | null
  production_live: Generated<number>
  production_live_at: number | null
}

export interface FeedbackCommentsTable {
  id: string
  item_id: string
  author_kind: string // 'user' | 'agent'
  author_user_id: string // the human, or the human who granted the agent
  author_label: string // display name, or the OAuth client name for agents
  body: string // a report's note, or a plain comment's text
  created_at: number
  // Report comments (migration 007). The request's ORIGINAL report is the comment whose id equals the item id.
  kind: Generated<string> // 'comment' | 'report'
  report_blob_key: string | null // INTERNAL, never in a response; null for plain comments
  capture_count: Generated<number> // captures numbered 1..n within this comment
  page_url: string | null
  captured_at: number | null
  release: string | null
  client_report_id: string | null // unique per (item_id, client_report_id): idempotent follow-up reports
  answers: Generated<string | null> // JSON array of an agent's suggested answers (migration 011); read, no longer written
  question: Generated<string | null> // an agent's reply fields, and who wrote it (migration 016)
  options: Generated<string | null> // JSON array of ReplyOption
  summary: Generated<string | null>
  agent: Generated<string | null>
  model: Generated<string | null>
}

export interface CommentAttachmentsTable {
  id: string
  item_id: string
  grant_id: string
  comment_id: string | null // set when a comment references it
  blob_key: string
  content_type: string
  size: number
  created_at: number
}

// OAuth (MCP access). Secrets (codes, tokens) are stored only as SHA-256 hashes.
// Scopes are space-separated strings, e.g. 'feedback.read feedback.write'.

/** A dynamically registered public client (RFC 7591). */
export interface OauthClientsTable {
  id: string // the client_id
  name: string
  redirect_uris: string // JSON array of strings
  created_at: number
  last_used_at: number | null
}

/** A pending authorization request awaiting the user's decision in the console. Single use. */
export interface OauthRequestsTable {
  id: string
  client_id: string
  user_id: string
  redirect_uri: string
  state: string | null
  code_challenge: string // PKCE S256
  scopes: string
  resource: string
  expires_at: number
  used_at: number | null
}

/** A user's consent for a client. At most one non-revoked grant per (user, client). */
export interface OauthGrantsTable {
  id: string
  user_id: string
  client_id: string
  scopes: string
  created_at: number
  last_used_at: number | null
  revoked_at: number | null
}

/** Authorization codes, keyed by the hash of the code. Single use. */
export interface OauthCodesTable {
  hash: string
  grant_id: string
  request_id: string // the oauth_requests row it came from (no FK; requests are cleaned up sooner)
  redirect_uri: string
  code_challenge: string
  resource: string
  scopes: string
  expires_at: number
  used_at: number | null
}

/** Access and refresh tokens, keyed by the hash of the full token string. */
export interface OauthTokensTable {
  hash: string
  kind: string // 'access' | 'refresh'
  grant_id: string
  family: string // refresh-token family id (one per grant issuance chain); access tokens carry their refresh token's family
  expires_at: number
  used_at: number | null // refresh tokens: set when rotated; presenting a used one revokes the grant
  revoked_at: number | null
  created_at: number
  scopes: string // space-separated; copied from the code, or the previous token on refresh
  resource: string // the resource the token is bound to
}

export interface DB {
  users: UsersTable
  sessions: SessionsTable
  login_attempts: LoginAttemptsTable
  projects: ProjectsTable
  project_origins: ProjectOriginsTable
  project_members: ProjectMembersTable
  upload_tokens: UploadTokensTable
  feedback_items: FeedbackItemsTable
  feedback_comments: FeedbackCommentsTable
  agent_activity: AgentActivityTable
  project_agent: ProjectAgentTable
  status_events: StatusEventsTable
  agent_pause: AgentPauseTable
  deployments: DeploymentsTable
  comment_attachments: CommentAttachmentsTable
  oauth_clients: OauthClientsTable
  oauth_requests: OauthRequestsTable
  oauth_grants: OauthGrantsTable
  oauth_codes: OauthCodesTable
  oauth_tokens: OauthTokensTable
}
