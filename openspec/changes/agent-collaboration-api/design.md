# Design

## Context

See proposal.md for motivation. Observed in the code:
- Statuses live in `packages/shared/src/status.ts` and are used by the console PATCH route (`z.enum(FEEDBACK_STATUSES)`) and by `set_feedback_status` in `apps/server/src/mcp/tools.ts`.
- OAuth scopes are `SCOPES = ['feedback.read','feedback.write']` in `oauth/shared.ts`, and `authorize.ts` defaults to `[...SCOPES]` when a client sends no `scope`. Adding a scope to `SCOPES` as-is would silently grant it to every existing client.
- MCP tools check scope and project visibility on every call; `/mcp` is the only place access tokens work. The console API accepts only session cookies.
- Blobs are a key/bytes store (`BlobStore`) with `deletePrefix`; `feedback_items` has no `updated_at`.

## Goals / Non-Goals

**Goals:**
- A thread, screenshots, preview link and human approval that a polling local runner can build on.
- Approval and release can't be reached by anything holding an MCP token, even a manipulated agent.

**Non-Goals:**
- The runner, worktrees, tunnels, merge/release (next change).
- Human image attachments, comment edit/delete, push notifications.

## Decisions

**Approve is console-session only, and MCP has no path to `approved`.** `POST /api/projects/:id/feedback/:itemId/approve` sits in the session-only console router. The MCP `set_feedback_status` input enum becomes `AGENT_STATUSES` (all but `approved`); the console PATCH also rejects `approved`, so one code path (`repo.approve`) is the only writer. Alternative: a separate scope for approval. Rejected: a scope can be granted to an agent by mistake, whereas "no tool exists" cannot.

**Approval is withdrawn by later agent activity.** Agent comment, attachment-referencing comment and preview change run in the same transaction as `UPDATE ... SET status='in_progress', approved_by=NULL, approved_at=NULL WHERE status='approved'`. This closes the gap where an agent changes the work after the human looked. Human comments leave it alone. The runner must still re-read the item before releasing; it can compare `approved_at` against the latest agent activity.

**`feedback.collaborate` is opt-in.** Introduce `DEFAULT_SCOPES = ['feedback.read','feedback.write']`; `SCOPES` (accepted values) gains the new scope; the authorize default uses `DEFAULT_SCOPES`. Existing grants and clients are unchanged. Alternative: fold into `feedback.write`. Rejected: write today means "set status"; widening it changes what existing grants can do.

**Attachments upload over MCP as base64.** `upload_attachment` returns an id; `add_comment` references ids. This keeps the "tokens only work on /mcp" boundary and one auth surface. Cost: 2 MB cap (about 2.7 MB base64 per call); screenshots fit. Alternative: a bearer-authenticated HTTP upload route. Rejected for now: widens token boundaries for modest gain. Rows live in `comment_attachments(id, item_id, grant_id, comment_id NULL, blob_key, content_type, size, created_at)`; `comment_id` is set when a comment references it, and a cleanup removes unreferenced rows (and blobs) older than 24 h, hooked into the existing OAuth cleanup timer. Content type is sniffed from magic bytes; the declared type is ignored. Blob key prefix `attachments/<itemId>/`, so removing an item uses `deletePrefix`.

**Comments.** `feedback_comments(id, item_id, author_kind, author_user_id, author_label, body, created_at)`, indexed on `(item_id, created_at, id)`. Agent author label is the OAuth client name; author_user_id is the granting user. Bodies are plain text; the web renders them as text and splits on `[imgN]`.

**Activity feed.** Add `feedback_items.updated_at` (set to created_at by migration), bumped by comment, status change, preview change, approve/withdraw. `list_changes` orders by `(updated_at, id)` ascending with a cursor on that pair, so ties don't skip. Alternative: add `updated_since` to `list_feedback`. Rejected: that tool's newest-first keyset cursor would need a second ordering mode; a separate tool is clearer to agents. Clock: `updated_at` is `max(now, previous+1)` per item is unnecessary; the `(updated_at, id)` cursor is sufficient.

**Preview URL.** Column on `feedback_items`; validated with `new URL`, protocol `https:`, ≤2048 chars. The web shows host and uses `target=_blank rel="noopener noreferrer"`.

**Digest and images.** `get_feedback` appends the preview, approval and thread sections, labelled as discussion, and returns images of the latest comment that has any (cap 4) through the existing `image()` helper. The thread is capped to 50 comments.

**Web.** Item page gains Thread (composer, agent/user styling, inline images), Approve button (hidden unless status is not approved/done/dismissed), preview link, `approved` chip. The status select omits `approved`.

## Risks / Trade-offs

- [Prompt injection via notes or comments reaching the runner's agent] → Approval gate and no release tool in MCP; digest frames the thread as data; runner-side hardening is part 2.
- [Orphan attachment blobs] → 24 h cleanup of unreferenced rows plus blob deletion; item deletion uses prefix delete.
- [Base64 over MCP is bulky] → 2 MB cap, 4 per comment; revisit with an upload route if screenshots get larger.
- [Withdrawal on agent activity could surprise] → The console shows that approval was withdrawn via the thread's agent comment; status goes to In progress, not New.
- [Single replica SQLite] → Transactions are short; no new concurrency concerns.

## Migration Plan

Migration `005_collaboration` adds the tables and columns (additive; `updated_at` backfilled from `created_at`). Existing OAuth grants keep their scopes. Rollback: the new columns and tables are unused by old code, so deploying the previous image is safe.

## Notes for the next change (runner)

Per-target-app setup should come from the target repo, not the runner: a machine-readable manifest (`.nooted/preview.yml`: setup/start commands, readiness URL, services, per-worktree env such as slot and port) plus a prose `NOOTED.md` the runner always injects into the agent's context, covering isolation of DBs and ports across concurrent worktrees. Worktrunk hooks create and remove per-worktree state. A first-run onboarding session proposes both files for review.
