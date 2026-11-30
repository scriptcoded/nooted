# Tasks

## 1. Server: storage and reporting tool

- [x] 1.1 Add migration `006_agent_activity` (table `agent_activity`: item id primary key with cascade, state, detail, since, heartbeat time) and the schema types; verify the migration test passes on a fresh database and on one at 005
- [x] 1.2 Add repo methods to set (same state keeps `since` and refreshes the heartbeat, a different state restarts it), clear and read activity with a server-computed `stale` flag (60 s, injectable clock), none of which touch `feedback_items`; verify unit tests including that `updated_at`, approval and `list_changes` output are unchanged by reports
- [x] 1.3 Add MCP tool `set_agent_activity` (enum state or `clear`, detail at most 120 characters, `feedback.collaborate`, project scope, not-found for other projects) and update the tool-inventory test to ten tools; verify tests for each spec scenario including missing scope and rejected state/detail

## 2. Server: console API

- [x] 2.1 Include `activity` (state, detail, since, last report, stale) in the console item detail and a compact `activity` (state, stale) per item in the item list, treating Done and Dismissed items as having none, members only; verify route tests including stale, finished item and non-member 404, and that the ETag changes when activity changes

## 3. Web

- [x] 3.1 Add an activity banner on the request page (spinner for working states, static marker for queued/waiting/needs_attention, label, detail as plain text, elapsed time computed in the browser, "Runner not responding, last seen …" when stale, nothing when absent) with 3 s polling while there is activity and a slower poll otherwise; verify typecheck and a manual check against a fake report
- [x] 3.2 Add the activity chip to the request list (spinner, marker or offline) with polling while any item has fresh activity; verify typecheck and a manual check

## 4. Runner

- [x] 4.1 Add `setAgentActivity` (state or clear, detail) to the Nooted client and the fake Nooted used in tests; verify the client tests
- [x] 4.2 Add the activity reporter to the orchestrator (immediate send on change, 20 s heartbeat for all tracked requests, clear on teardown and clean shutdown, composed text only, one log line per outage, never blocking work) and call it from the phase and job boundaries: queued, thinking, starting_preview, implementing, testing, releasing, waiting, needs_attention; verify orchestrator tests for each transition, heartbeat timing with a fake clock, clearing, and outage tolerance

## 5. Docs and end-to-end

- [x] 5.1 Document the tool and the indicator in the README (MCP tool list, what each state means, the 60 s staleness rule, that the agent itself cannot set it); verify names against `tools/list`
- [x] 5.2 End-to-end check: extend the runner e2e so a request walked through triage, go, review and release shows the expected activity sequence in the fake Nooted and is cleared at the end; verify `pnpm typecheck` and `pnpm -r test` pass
