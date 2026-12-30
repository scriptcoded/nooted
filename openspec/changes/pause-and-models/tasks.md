# Tasks

## 1. Server

- [x] 1.1 Migration (next free number) for the two model columns and the pause row, registered in `migrate.ts` and `schema.ts`; verify in `migrate.test.ts` that existing projects get `sonnet` and `opus` and nothing is paused
- [x] 1.2 `GET` and `PUT /api/agent`; verify in route tests for admin, member (403), signed out (401), who and when, and that pausing twice keeps the first
- [x] 1.3 `PATCH /api/projects/:id` takes the two models; project list and detail send members only id and name (and `canManage`); verify in `projects.test.ts`, including `haiku` rejected and every hidden field absent for a member
- [x] 1.4 `list_changes` returns `agent`; verify in `mcp.test.ts` with no entries, while paused and after a model change

## 2. Console

- [ ] 2.1 No Settings tab or public key column for members, and the settings address redirects them; verify with a browser test as member and as admin
- [ ] 2.2 Two model fields in the Agent part of Project settings; verify with a browser test that a change is saved and shown after reload
- [ ] 2.3 Pause button, notice with icon and name, in the sidebar, the older pages' top bar and next to the list button on narrow screens; the paused hold's wording, without time or "Run anyway"; verify in `request-page.spec.ts` as admin and member, at 390 px, and look at the pictures from `SHOTS=<dir>` in light and dark

## 3. Runner

- [ ] 3.1 The Nooted client parses `agent` (absent allowed), and the fake Nooted can set it; verify in `nooted-client.test.ts`
- [ ] 3.2 Paused as a reason in the hold from `usage-limits`, rechecked every poll; verify in `orchestrator.test.ts`: a running step finishes, comments are kept and handled once after resume, approval still releases, two origins pause separately, a restart starts nothing before the first poll
- [ ] 3.3 Model per phase with the precedence in the design; verify in `orchestrator.test.ts` and `projects.test.ts`, including a change between turns, a file model ignored and logged once, and an old server with a `haiku` file value
- [ ] 3.4 `Agent` in the implementing phase with its prompt line, and the four environment variables both in the environment and in `--settings`; verify in `agent.test.ts` and `prompt.test.ts` for every phase, including that inherited values are replaced
- [ ] 3.5 One real implementing turn in a scratch repository with a subagent definition naming `model: haiku` and an MCP server, a user setting that sets `CLAUDE_CODE_SUBAGENT_MODEL`, and a request to delegate and to `git push` from the subagent; verify in the result's per-model usage that only Opus and Sonnet appear, the push is denied, the MCP server is not loaded and the cost covers the subagent; write what was found in the design

## 4. Together

- [ ] 4.1 README: pause, the two models, that `model` in the files is no longer used, update server and runner together; verify by reading it against the specs
- [ ] 4.2 Run `pnpm typecheck`, all unit tests and the SDK's browser tests; all pass
- [ ] 4.3 With the user's server and runner restarted by the user: pause, comment on a request, see it held, resume, see one reply

## Workflow follow-up

- Archive `quiet-ui` and `usage-limits` before this change.
