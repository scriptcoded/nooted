# Design

## Context

See proposal.md for motivation. Observed in the code:
- `feedback_items` holds `note`, `url`, `captured_at`, `release`, `blob_key`, `capture_count`, `client_report_id`, `reporter_id`. The report blob (`projects/<p>/reports/<itemId>.json.gz`) holds the full payload: captures with rrweb events, device, and so on. Older blobs may be a "legacy" shape with no captures (`report-store.ts` returns `kind: 'legacy'`).
- `feedback_comments` holds `id, item_id, author_kind, author_user_id, author_label, body, created_at`; attachments hang off comments.
- `loadReport` and the render cache (`render/cache.ts`: `projects/<p>/renders/<itemId>/v<N>/`) are keyed by item. The console detail route, the events route (`/captures/:n/events`), the digest and `get_capture_frames` all take one report per item. Capture numbers are already per report.
- Deleting a project removes `projects/<id>/` blobs by prefix, which covers reports and renders.

## Goals / Non-Goals

**Goals:**
- One model: every report is a comment; the original request is the first one; capture numbers are per comment.
- No loss and no behaviour change for existing requests; the console and the agent digest look the same for a request with one report.
- A later change can add report comments from a preview without touching storage again.

**Non-Goals:**
- New ways to create report comments, SDK or loader work, tokens.
- Dropping the item columns, or merging report blobs.

## Decisions

**The original report comment's id is the request's id.** The first comment of a request gets the same id as the request. Then the render cache prefix (`renders/<commentId>/…`) stays valid for every existing request with no re-render, the legacy URLs map directly, and "the original report" is addressable without a lookup (the default for `get_capture_frames`). Comment ids are unique within their own table, so this clashes with nothing. Alternative: fresh ids with a lookup. Rejected: it invalidates caches for no gain.

**Columns on `feedback_comments`, not a new table.** Migration 007 adds `kind` (`comment` | `report`, default `comment`), `report_blob_key`, `capture_count`, `page_url`, `captured_at`, `release`, `client_report_id`, plus a unique index on `(item_id, client_report_id)` where it is not null for idempotent retries. The device and the captures stay in the blob, as today. Alternative: a `reports` table joined to comments. Rejected: a 1:1 table adds a join for no benefit.

**Backfill in the migration, in SQL.** One `INSERT … SELECT` from `feedback_items` joined to `users` creates the first report comment per existing request: `id = item.id`, `kind = 'report'`, author = the reporter (label = their name), `body = note`, blob key and counts copied, `created_at = item.created_at` so it sorts first. Idempotent by the unique index. Existing blobs are not touched.

**Item columns stay as a denormalized summary.** `note`, `url`, `release`, `captured_at`, `client_report_id` (project-level idempotency) and `capture_count` stay populated for the original report so the list, `list_changes`, the digest header and the runner need no join. `blob_key` on the item is superseded (nothing reads captures from it any more); it stays so no column is dropped in SQLite.

**Ingest writes both in one transaction.** After the blob is stored at `projects/<p>/reports/<itemId>.json.gz`, one database transaction inserts the request and its first report comment (`id = item id`). A unique violation on `(project_id, client_report_id)` still returns the existing request and removes the new blob. Later reports go through `addReportComment(projectId, itemId, reporter, report)`, which stores a blob at `projects/<p>/reports/<commentId>.json.gz`, inserts the comment, bumps the item's `updated_at` (a person's comment: it leaves an approval in place) and is idempotent by `(item_id, client_report_id)`.

**Report store and render cache are keyed by comment.** `loadReport` takes `{ id: commentId, blobKey: report_blob_key }`; renders use `renders/<commentId>/…`. Because the original has the item's id, both keep their existing keys for existing requests.

**Console API shape.** The detail response keeps the item summary and replaces the top-level `captures`, `device` and `legacy` with fields on each report comment: `kind`, and for reports `{ url, capturedAt, release, device, legacy, captures[] }` (capture summaries as today, no events). The events route becomes `GET …/feedback/:itemId/comments/:commentId/captures/:n/events` (404 for non-members, unknown comments, comments that are not reports, unknown `n`); the old per-item route is removed and the web updated in the same change. Plain comments are unchanged.

**Console UI.** The page pins the comment whose id equals the request id as the Original request, rendered as today (note with `[n]` references, capture cards, player). Below it: composer, then the other comments newest first. A report comment renders its note and its own capture cards, reusing `CaptureCard`, `CaptureDialog` and the player with a comment-scoped capture id (`<commentId>:<n>`), so `[n]` jumps to that comment's capture and two comments' captures never collide in the DOM.

**Agent digest.** The header and original note stay as today. The thread lists each comment with its id; a report comment adds its page, release and captures (page, viewport, selected elements, or the recording's duration, errors and timeline) numbered within it. Images: the original report's stills (at most 4, as today) and the newest later report comment's stills (at most 4), each labelled with its report ("Original request" or the comment id) and capture number, plus the existing attachment images (at most 4). `get_capture_frames(itemId, capture, commentId?)` defaults to the original; unknown comment, non-report comment or unknown capture is not found. Text taken from captures stays limited as in the existing "No raw recording data" requirement.

**Runner and list unaffected.** A report comment is a person's comment, so `list_changes` shows `latestComment.authorKind = user` and the runner starts a review round as it does for any comment. The runner's prompts say "`[n]` captures" in general terms and stay valid.

## Risks / Trade-offs

- [The migration touches every existing request] → It is a single idempotent `INSERT … SELECT`; the tests build a pre-007 database with real blobs (current and legacy shape) and check the first comment, ordering, numbering and the unchanged list; the migration test also runs it twice.
- [A missing or corrupt old blob now fails at the comment, not the item] → Same failure as today: the detail answers 500 for that report; plain comments and the status still work (the detail loads reports per comment and reports the failing comment).
- [Digest size grows with many report comments] → Text is bounded by the existing 50-comment window; images are capped at 4 per source; the rest are fetched on demand with `get_capture_frames`.
- [Two ids that are equal (comment = request) could be confused in code] → Documented; code paths take them as separate parameters, and tests include a follow-up report comment with a different id.
- [`feedback_items.blob_key` and `capture_count` look authoritative but are not] → Documented as superseded in the schema comments; nothing reads captures from them after this change.

## Migration Plan

Deploy runs migration 007 at startup: add columns and the unique index, then backfill. Existing blobs, renders and URLs keep working (the original comment's id is the request id). Rollback is the previous image: it ignores the new columns and the new comment rows (it would list report comments as plain comments, which is cosmetic). Take a copy of the SQLite file before deploying, since it is a data migration.
