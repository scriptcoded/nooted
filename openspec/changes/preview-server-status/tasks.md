# Tasks

## 1. Server

- [ ] 1.1 Migration (next free number): `request_previews`, copying `preview_status`; register it and add it to `schema.ts`; verify in `migrate.test.ts` that the three old values map and other requests have no row
- [ ] 1.2 Preview repo: write, read with the 60 s rule, log limits, clearing; `set_preview_url` writes it and approval's `noPreview` reads it; verify in repo tests, including that state reports leave `updated_at` and approval alone and that a `set_preview_url` state never ages
- [ ] 1.3 `set_preview_state` tool, restart request in `list_changes`, state in the digest without log lines; README tool table; verify in `mcp.test.ts` and `digest.test.ts`, including scope and project checks
- [ ] 1.4 Restart route and `preview` in the request detail (`state`, `reason`, `restartable`, `askedAt`, `log` for admins); preview token refused unless running or unknown; verify in `routes.test.ts` for member, admin, outsider, preview token, each refusal, a double ask, and that comments, history and approval are unchanged

## 2. Runner

- [ ] 2.1 `NootedClient.setPreviewState`, `previewRestartRequestedAt` in entries, fake Nooted (with and without the tool); state reporter with a 20 s heartbeat, Stopped on shutdown and recovery; verify in `nooted-client.test.ts` and `orchestrator.test.ts`, including an older server
- [ ] 2.2 Per-request preview queue; map today's start and tunnel steps to the states; output tail through the redactor; verify in `orchestrator.test.ts`: first start, failed start (still needs attention), address late, tunnel exit
- [ ] 2.3 Exit watch, port checks and automatic restarts; verify with fake processes and clock: exit, hang, 500 answers, fourth crash, approved request, runner's own kill not counted
- [ ] 2.4 Handle restart requests from the poll once; verify: during a turn, with and without a slot, during teardown, failing restart posts nothing, runner restarted with a handled request
- [ ] 2.5 `restart_preview` tool, `SESSION_TOOLS`, prompt line; verify in `tools.test.ts`, `agent.test.ts` and `prompt.test.ts`, including no preview and the fourth call in a turn

## 3. Request page

- [ ] 3.1 `request-status.ts` takes the preview state; verify in `request-status.test.ts` for each state in review and while working, and with the runner silent
- [ ] 3.2 State and Restart button next to the title and as main action, errors, admin log section, 3 s refetch while starting, restarting or asked for, Open preview rule; verify in `request-page.spec.ts` and `sizes.spec.ts` at 390 px touch, and look at the `SHOTS=<dir>` pictures in light and dark

## 4. Together

- [ ] 4.1 `pnpm typecheck`, all unit tests and the SDK's browser tests pass
- [ ] 4.2 With server and runner restarted by the user, on one real request: kill the dev server and see it come back with the same address; press Restart while the agent works; stop the runner and see Stopped

## Workflow follow-up

- Archive `agent-activity-indicator`, `preview-domain` and `quiet-ui` before this change.
- `report-attachments` also modifies "Session tools" in `runner-agent-session`. Whichever is archived second must first update its copy to include the other's tool.
