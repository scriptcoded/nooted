# Tasks

## 1. Migration, schema and repo

- [x] 1.1 Add migration `007_report_comments` (columns `kind`, `report_blob_key`, `capture_count`, `page_url`, `captured_at`, `release`, `client_report_id` on `feedback_comments`; unique index on `(item_id, client_report_id)` where not null; backfill one report comment per existing request with `id = item.id`, author = reporter, `body = note`, created_at = the item's) and update `db/schema.ts` (mark the item's `blob_key` and `capture_count` as superseded); verify the migration test: a pre-007 database with current and legacy-shape blobs migrates, each request gets exactly one first report comment, ordering puts it first, and a second run changes nothing
- [x] 1.2 Extend the feedback repo: comment listing returns kind and report fields, `addReportComment(projectId, itemId, reporter, report)` (stores the blob under `projects/<p>/reports/<commentId>.json.gz`, inserts the report comment, bumps `updated_at`, leaves approval alone, idempotent by client report id, cleans up the blob on failure); verify repo tests incl. numbering per comment, approval kept, idempotent retry, blob removed on a failed insert

## 2. Ingest and report store

- [x] 2.1 Make ingest create the request and its first report comment (`id` = request id) in one transaction, keeping project-level idempotency by client report id and blob cleanup on a unique violation; verify the ingest tests: 201 creates both, a retry returns 200 with the same id and no duplicates, the list entry and capture count are unchanged
- [x] 2.2 Key the report store by comment (`{ id: commentId, blobKey }`) with the same cache behaviour and the legacy fallback; verify report-store tests incl. two comments of one request do not share a cache entry

## 3. Console API

- [x] 3.1 Return the thread from the item detail with each report comment's metadata and capture summaries (no events), replacing the top-level `captures`, `device` and `legacy`; one failing report blob must not hide the other comments; verify route tests: original plus a follow-up report comment, legacy report, plain comments unchanged, non-member 404
- [x] 3.2 Replace the per-item events route with `GET …/comments/:commentId/captures/:n/events` (404 for non-members, unknown items, unknown or non-report comments, unknown `n`; immutable cache); verify route tests for each 404 case and that the follow-up comment's capture 1 differs from the original's

## 4. Rendering and agent tools

- [x] 4.1 Key the render cache and its callers by comment id (the original's renders stay under the request id, so no invalidation); verify cache and renderer tests incl. same capture number in two comments renders separately and an existing request's cached renders are still hit
- [x] 4.2 Update the digest and tools: list report comments with their id, note and own captures; images for the original report and the newest later report comment (at most 4 each, labelled with their report), existing attachment images unchanged; `get_capture_frames` takes optional `commentId` (default the original; unknown, non-report or unknown capture is not found); verify mcp and digest tests per spec scenario, including no raw rrweb data, other-project not-found and image caps

## 5. Web

- [x] 5.1 Pin the original request (the comment whose id equals the request id) at the top of the item page exactly as today, and render a report comment in the thread with its note, `[n]` references and its own capture cards, player and large view using comment-scoped capture ids, with the events hook calling the new route; verify typecheck, the web build and a manual check with a request that has a follow-up report comment

## 6. Docs and end-to-end

- [x] 6.1 Document the model (every report is a comment, original request pinned, `[n]` per report, `get_capture_frames` `commentId`) in the README and the superseded item columns in the schema comments; verify names against `tools/list` and the code
- [x] 6.2 End-to-end check: ingest a report with captures, add a follow-up report comment through `addReportComment`, then read the detail, the events of each, the digest and `get_capture_frames` with and without `commentId`; verify the runner's tests still pass untouched and `pnpm typecheck` and `pnpm -r test` pass

## Workflow follow-up

- Take a copy of the production SQLite file before deploying, then check one real request and one with several comments after the migration.
- Archive the change after that check.
