# Design

## Context

See `proposal.md` for why. The limits are the owner's rules and are settled. What shapes the approach:

- The runner starts agent steps in three places (`discussionTurn`, `implementJob`, and the review branch of `decideCore` in `apps/runner/src/orchestrator.ts`), all through `runAgent`. It talks to Nooted only through MCP.
- `decide` runs on every tick and a job is one action. `maxActive` counts requests with a worktree; queued ones have none.
- Activity (`agent_activity`) has a heartbeat, goes stale after 60 s and never counts as activity on a request.
- The agent driver runs `claude -p ... --output-format json` and parses one JSON result. There is no usage handling.
- Admin means `isInstanceAdmin`; both the session and the MCP token carry it.

**Checked on this machine (Claude Code 2.1.358, 30 Dec 2026), not documented by Anthropic:**

- `claude -p "/usage" --output-format stream-json --verbose` costs nothing and calls no model. Besides the text, one message carries `usage_report.rate_limits.limits`, an array with `kind` (`session`, `weekly_all`), `percent` and `resets_at` (ISO time). The weekly reset here is Tuesday 01:00 Stockholm time, not Monday.
- The binary mentions `rate_limit_event` with `unifiedWindows` (`utilization`, `resets_at`) in stream output. Its exact shape is **unverified**.

The documentation of `/usage` covers only the interactive screen. It says the screen can show last-known figures up to 60 minutes old when the request for them fails.

## Goals / Non-Goals

**Goals:** agent work never starts past a mark without an admin saying so; a held request starts by itself; a waiting state that `pause-and-models` can add a reason to.

**Non-Goals:** stopping a running step; guaranteeing usage stays under the mark (a running step and the owner's own use go past it); pause.

## Decisions

**Read the structured figures, not the text.** The runner parses `usage_report`, so no dates in words or time zones are parsed. It runs the command in its state folder with the agent's environment, `--no-session-persistence`, no MCP servers, and a 30 s limit. A reading is reused for at most 30 s, so several requests checked at once share it.

**Fallback in two steps.** The driver moves to `stream-json --verbose` and takes the last `result` line as the result and the latest `rate_limit_event` as figures. The runner keeps the newest figures from either source in its state file. A window past its reset counts as 0%; a weekly reset moves on 7 days. No figures means no waiting. Holding work because nothing is known would stop all work after a Claude Code update.

**The event's shape is still unseen.** No real agent turn was run while building (it uses the owner's plan), so the parser is tolerant: any object in the event that names a window (`five_hour`, `session`, `seven_day`, `weekly_all` and the like, as its key or in a field) with a reset time and a `percent`, `used_percentage` or `utilization` counts. A `utilization` up to 1 is read as a fraction, above that as percent. The tests use made-up examples. The fallback only matters while `/usage` fails.

**The agent log keeps the outcome, not the stream.** With `stream-json` the output holds everything the agent read, so the request's `agent.log` gets the error output and the `result` line, as before.

**The arithmetic is one pure module** (`packages/shared/src/usage.ts`), used by the runner to decide and by the console to draw. With `W` = 7 days and `start` = weekly reset − `W`:

- `mark(t) = min(95, 100 · (t − start) / W + ahead)`, the fraction clamped to 0..1.
- Held by the week when `used >= mark(now)`. Start: the reset if `used >= 95`, else `min(reset, start + (used − ahead) / 100 · W)`.
- Held by 5 hours when `used >= fiveHourMark`. Start: the reset. No open window means 0%.
- Both: the later time and its reason.

Scenarios, week from Tue 29 Dec 01:00 to Tue 5 Jan 01:00, settings 60 and 15:

| Now | 5-hour | Weekly | Result |
|---|---|---|---|
| Tue 29, 09:00 | low | 20% (mark 19.8) | waits until 09:24 |
| Wed 30, 13:45 | 50% | 34% (mark 36.9) | runs |
| Wed 30, 14:00 | low | 50% (mark 37.0) | waits until Thu 11:48 |
| Wed 30, 18:00 (owner used more) | low | 55% (mark 39.4) | waits until Thu 20:12 |
| Wed 30, 14:00 | 70%, reset 16:10 | 38% (mark 37.0) | weekly 15:38, 5-hour 16:10: waits until 16:10 |
| Sun 3, 10:00 | low | 93% (mark 91.8) | waits until Sun 12:02 |
| Sun 3, 10:00 | low | 96% | waits until the reset, Tue 01:00 |
| Mon 4, 01:00 | low | 94% (mark 95) | runs |
| Mon 4, 22:00 | 80%, reset 00:30 | 97% | waits until Tue 01:00, then both are new and it runs |

At the computed time the mark equals the usage, so the runner checks one second later. The console shows the weekly time to the nearest hour ("around 12:00") and a 5-hour reset to the minute; "tomorrow" or a weekday when it isn't today.

**Gate before the job, not inside it.** When a step is due, the job first checks. Held: it records `hold {reason, until, checkAt}` on the tracked request and returns without changing the phase or `handledCommentAt`. `decide` skips the step until `checkAt` (the earlier of 5 minutes and the start time), a changed setting or a pass, and goes on with everything else: teardown, release, restarting a preview. Keeping the phase means an approval during a held round releases the reviewed commit, as today. A first round that is held starts its preview only when it starts.

**Concurrency is unchanged.** Held requests keep counting toward `maxActive`, so no more than `maxActive` steps start when a limit lifts, which bounds how far a mark is overshot. Queued requests are shown as held while a limit holds. A request with a pass is given a place without counting the held ones.

**Waiting is an activity state.** `held` joins `ACTIVITY_STATES`, with nullable columns `hold_reason`, `hold_until` and `run_anyway_at` on `agent_activity` (migration: the next free number). This gives the stale handling for free: with the runner off, the page says so instead of promising a time. `pause-and-models` adds the reason `paused` with no time; with several reasons the one without a time, else the latest, is reported.

**One MCP tool.** `sync_usage(projectId, usage?)` (`usage` may be `"unknown"`) stores the figures and returns settings and passes. The runner also calls it before each step, so a changed setting applies to the next one. It reads usage every 5 minutes and sends it for each project, so the Agent page stays current; while something is held it also calls without figures on every tick, so Run anyway and changed settings act within seconds. If the call fails, the runner uses the last settings it got, else 60 and 15. Settings and figures live in a table `project_agent` (next free number), which `pause-and-models` can extend.

**Run anyway is a mark on the held row.** `POST /api/projects/:id/feedback/:itemId/run-anyway` (session only, admin) sets `run_anyway_at` when the row is fresh, `held` and held by a limit. Any other state reported by the runner clears it. The runner takes it as a pass for the next step and drops it as that step starts. Pause is not a limit, so Run anyway won't override it.

**While held.** A held round that was reviewed before keeps its preview, also when the hold follows a conflict found at release (phase `implementing`); the default branch is merged into the worktree only when the round may start. Approve is offered on a held request from round 2 when it has a preview and the last approval did not just end without a release (the console knows that from the status history).

**Wording in the status module.** `held` comes after the stale and needs-attention branches. The reason texts are fixed there:

- Weekly: "The agent has a weekly limit, and a lot of it is already used, so new work is being spread out."
- 5-hour: "The agent has a limit that resets every few hours, and a lot of it is already used."

**The Agent page is in the new look**, at `/projects/$projectId/agent` under `_quiet`, after the "Console" page of the design. It links to the existing page as "Project", and the existing tabs link to "Agent". The old sections are not redrawn here, and closing them to members is `pause-and-models`.

### Defaults for the owner to confirm

1. **Replies wait too** (confirmed 2026-12-30), not only rounds: they use the plan.
2. **Marks are per project, usage is shared** by every project on the runner.
3. **Only an admin's runner can use `sync_usage`**, so figures and marks stay with admins. A runner signed in as a member works with 60 and 15 and logs a warning.
4. **Approve is offered while a later round is held**, merging the earlier round. The comment that started the held round is then not acted on.
5. **Only the all-models weekly limit counts.** A limit for one model is ignored; reaching it fails the step as today.

## Risks / Trade-offs

- [A Claude Code update changes either output] → Two sources, then work goes on unthrottled and the Agent page says usage is unknown. A warning is logged once. Parser tests use captured output.
- [Figures are up to 60 minutes old when Claude's usage service fails] → Accepted; the next good reading corrects it.
- [One large step goes far past a mark] → Accepted by the rule that a running step finishes. The 95% cap and the 60% default leave room.
- [Waits of days hold both places under `maxActive`] → Nothing could start anyway; Run anyway gets its own place.
- [A collaborating agent of an admin reports false figures] → They change only what the page shows; the runner decides from its own reading.

## Migration Plan

Update the server, then the runner: an older server rejects `held` and has no `sync_usage`. An older runner with a new server enforces nothing, and the Agent page says usage is unknown. The migrations only add a table and nullable columns. The runner's state file gets optional fields, same version. The user restarts their dev server and runner.
