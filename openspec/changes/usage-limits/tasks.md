# Tasks

## 1. Shared

- [x] 1.1 `usage.ts`: marks, hold and start time from readings, settings and `now`, including windows past their reset and the combination of reasons; verify in `usage.test.ts` with every row of the table in `design.md`, usage exactly at a mark, a setting of 0 and no readings
- [x] 1.2 `held` in the activity states and labels, and the reason type; verify in `activity.test.ts`
- [x] 1.3 The held branch of `requestStatus`, the "Waiting" group and the time wording; verify in `request-status.test.ts` with a fixed `TZ`: today, tomorrow, a weekday, 7 days ahead, past, stale, New, round 1, round 2 and "Starting now", and that no held text contains "%", "pace" or "mark"

## 2. Server

- [x] 2.1 Migration (next free number): table `project_agent` and the three columns on `agent_activity`, in `migrate.ts` and `schema.ts`; verify in `migrate.test.ts` that existing activity rows survive
- [x] 2.2 `set_agent_activity` takes `held` with reason and time, and the list and detail return them; verify in `activity-repo.test.ts`, `mcp.test.ts` and `routes.test.ts`, including a missing reason and that the request's activity time is unchanged
- [x] 2.3 `sync_usage` and the README tool table; verify in `mcp.test.ts`: figures, unknown, no figures, passes returned, and refusal of a member, a missing scope and a hidden project
- [x] 2.4 Admin routes to read and change usage settings, and the Run anyway route; verify in `routes.test.ts`: 403 for members, 404 hidden project, 400 bad values, 409 not held or stale, and that a new activity state clears the pass

## 3. Runner: reading usage

- [x] 3.1 Usage reader for `/usage` with a timeout, reuse and fallback to the last figures; verify with a stub binary and captured output (account details removed): good, missing report, garbage, timeout, window past its reset
- [ ] 3.2 Capture the stream output of one real, very small agent turn (ask the user first, it uses the plan) and record the shape of `rate_limit_event` in `design.md`
  - Open: a real turn uses the owner's plan, so none was run. The parser is tolerant and tested with made-up examples.
- [ ] 3.3 Driver on `stream-json --verbose`: result from the last `result` line, figures from the latest event; verify in `agent.test.ts` with the captured output, including budget, error, timeout and abort as before
  - Built and tested with a made-up stream; open until it is checked against the output of 3.2.

## 4. Runner: holding

- [x] 4.1 `sync_usage` and `held` in the Nooted client and fake Nooted, with the 5-minute report and the per-tick call while held; verify in `nooted-client.test.ts` and `orchestrator.test.ts`, including a failing call
- [x] 4.2 Gate all three places that start a step; hold fields in the state file; verify in `orchestrator.test.ts` with a fake clock: held reply, held round, later start time, raised mark, comments collected, Start work while held, and that release and teardown don't wait
- [x] 4.3 Passes, queued requests and restart; verify in `orchestrator.test.ts`: one step only, a queued request with all places held, never more than `maxActive` otherwise, and a restart while held in review
- [x] 4.4 README: the limits, the admin sign-in and what happens when usage can't be read; verify by reading it against the specs
- [x] 4.5 The two cost-limit comments in `runAgent` without amounts, which go to the log instead; verify in `orchestrator.test.ts` for both, checking that no comment or activity text contains "$"

## 5. Web

- [ ] 5.1 "Waiting" group, held status box, Run anyway for admins and Approve after round 1; verify in `request-page.spec.ts` as admin and member, with the seeds it needs
- [ ] 5.2 Agent page with bars, settings, unknown and old figures, and the links between it and the existing settings (for admins only), and what a member sees at its address; verify in a new browser test with keyboard use and touch at 390 px, and look at light and dark pictures from `SHOTS=<dir>`

## 6. Together

- [ ] 6.1 `pnpm typecheck`, all unit tests and the SDK's browser tests pass
- [ ] 6.2 With server and runner restarted by the user, set the 5-hour mark below current usage: a real request waits and shows the time, Run anyway starts one step, and raising the mark releases the next

## Workflow follow-up

- Archive `agent-activity-indicator` and `quiet-ui` before this change, and this change before `pause-and-models`.
