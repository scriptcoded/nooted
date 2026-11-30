# Design

## Context

See proposal.md for motivation. Observed in the code:
- `feedback_items.updated_at` is bumped by comments, status changes, preview changes and approvals, and `list_changes` is ordered by it; an agent comment or preview change after approval withdraws the approval. Anything that reused `updated_at` for a heartbeat would flood the runner's poll and withdraw approvals.
- The console item page and list use TanStack Query (`apps/web/src/queries.ts`) over the console API (`projects/routes.ts`, `feedback/routes.ts`) with ETags; there is no push channel.
- The runner's orchestrator already knows each request's phase and when turns, previews and releases start and end; reporting tools exist only for the runner (`NootedClient`), while the coding agent gets just `read_request`, `comment` and `screenshot`.

## Goals / Non-Goals

**Goals:**
- A person can tell "working on X", "waiting for me", "needs attention", "runner not responding" and "nothing happening" apart, live.
- Reporting can never be mistaken for, or cause, request activity.

**Non-Goals:**
- Percent progress, streaming the agent's tool calls, push delivery, notifications.

## Decisions

**Separate table.** `agent_activity(item_id primary key, state, detail, since, heartbeat_at)` with a cascade from the item. Reads join it; writes never touch `feedback_items`. This is the only way to satisfy "not request activity" without special-casing `updated_at` in every consumer. Alternative: a column on `feedback_items`. Rejected: the item's `updated_at` and approval-withdrawal logic live in the same row's write paths, and a missed special case would be a silent approval bug.

**Fixed vocabulary, runner-composed text.** States are an enum; `detail` is plain text of at most 120 characters that the runner writes from templates ("Making the change", "Replying to your comment", "Booting the preview", "Waiting for your reply"). The coding agent has no tool for it and its text never reaches it, so a manipulated agent cannot put words on the banner.

**Heartbeat plus server-side staleness.** The runner re-sends every 20 s; a report with the same state keeps `since` and refreshes `heartbeat_at`, a different state resets `since`. The server computes `stale = now - heartbeat_at > 60 s` when reading, with an injectable clock, so a crashed runner never leaves "implementing" on screen: stale entries render as "Runner not responding, last seen …". Done and Dismissed requests report no activity regardless of the row.

**Scope.** `set_agent_activity` requires `feedback.collaborate`, the same grant the runner already uses; no new scope. It is not given to the agent in the runner's per-session tools.

**Polling in the console.** The item page query refetches every 3 s while the page is visible and the activity is present (and every 15 s otherwise, to notice a new one); the list refetches every 5 s while any item has fresh activity. ETags keep unchanged responses cheap. The elapsed time is computed in the browser from `since`, so it ticks without requests. Alternative: SSE. Rejected for now: more server machinery for a single replica that polls fine at this scale.

**Where the runner reports from.** One small `activity` helper in the orchestrator: `set(request, state, detail)` records the current activity in memory and sends it immediately when it changes; one interval timer (20 s) re-sends every tracked request's current activity; `clear` on teardown and on clean shutdown. Phase transitions and the existing job boundaries (turn start/end, preview start/ready, release start/end, attention, queueing) call it. Failures are logged once per outage and never block work.

## Risks / Trade-offs

- [Many tracked requests mean many calls every 20 s] → One call per request is small; if it grows, add a batch tool later.
- [A clean-looking "waiting" can be wrong if the runner dies right after] → The 60 s staleness window turns it into "runner not responding".
- [Clock skew between runner and server] → The server stamps `since` and `heartbeat_at` itself; the runner sends no times.
- [Polling load from open tabs] → Intervals back off to 15 s when there is no fresh activity; ETags answer unchanged state with 304.

## Migration Plan

Additive: migration `006_agent_activity` creates the table; nothing changes for existing data. An older runner simply never reports, and the console shows no indicator. Rolling back the server image is safe because old code ignores the table.
