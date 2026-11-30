# Proposal

## Why

A request's first report holds the note and the captures (pointed-at elements, recordings), while comments hold only text and images, so captures can exist only once, at the start. The next step is feedback given on a running preview, which has to arrive as more reports on the same request. That is simplest if a report is just a kind of comment: the original request becomes the first comment, and any later report is another one, with its own note and its own captures, in one uniform thread that people and agents read the same way.

## What Changes

- A comment can be a **report**: its body is the note, and it carries a page URL, report time, release and **captures numbered from 1 within that comment**, so `[n]` in a note refers to that comment's own capture.
- A request's **original report becomes its first comment** (author: the reporter). **A migration** turns every existing request's report into that first comment, so there is one model and no special case.
- The original report comment reuses the **request's id as its own id**, which keeps existing render caches and makes "the original report" the default everywhere.
- Report ingestion creates the request **and** its first report comment together. An internal `addReportComment` function adds later report comments (used by a later change; no new public endpoint here).
- The console shows the **original request pinned at the top** exactly as today, then the composer, then the thread newest first, where a report comment shows its note and its own capture cards and player.
- The console API returns the thread with each report comment's capture summaries; the **capture-events route moves under the comment**.
- The agent digest lists report comments with their own captures; `get_feedback` returns images for the original report and for the newest later report comment (at most 4 each); `get_capture_frames` takes an optional `commentId`.
- The render cache and the report cache are keyed by comment.

## Capabilities

### New Capabilities

None. Reports become a kind of comment inside existing capabilities.

### Modified Capabilities
- `feedback-comments`: a comment may be a report; the original request is the first comment; thread display.
- `feedback-detail`: the item page, note references, capture display and the item/capture API are scoped to a report comment.
- `mcp-server`: the digest lists report comments with captures; images for the original and the newest follow-up report; `get_capture_frames` takes a `commentId`.
- `report-ingestion`: ingestion creates the request and its first report comment; raw storage is linked to the report comment; the list count means the original report's captures.
- `capture-rendering`: renders are cached per report comment.

## Impact

- **Server** (`apps/server`): migration `007_report_comments` (columns on `feedback_comments`, backfill, unique index), repo (`addReportComment`, comment listing with report fields), ingest, report store keyed by comment, console detail and events routes, MCP digest and `get_capture_frames`, render cache key and callers.
- **Web** (`apps/web`): pinned original request, report comments in the thread with capture cards, capture-events hook scoped to a comment.
- **Runner** (`apps/runner`): no change; its tests are re-run and its prompts' `[n]` wording stays valid.
- **Data**: a one-time backfill of every existing request. Existing report blobs stay where they are and are referenced by the new comment rows.
- **Out of scope**: preview tokens, SDK and loader changes, the "Open preview" button, creating report comments from any endpoint other than the existing ingest (the later `preview-feedback` change).
