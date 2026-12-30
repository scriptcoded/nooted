# Tasks

## 1. Shared and server

- [ ] 1.1 Provider, Go models with prices, Go usage and its hold rule in `@nooted/shared`, and the wording of the Go holds; verify with unit tests
- [ ] 1.2 Migration 016 and schema; provider and Go models in `PATCH /api/projects/:id`, hidden from members; verify in `migrate.test.ts` and `projects.test.ts`
- [ ] 1.3 `list_changes` names provider, Go models and Claude items; `sync_usage` stores Go's figures; verify in `mcp.test.ts`
- [ ] 1.4 `continue-with-claude` route and the detail's field; verify in route tests for admin, member, wrong status and a project on Claude

## 2. Runner

- [ ] 2.1 Go module: key file, usage reader, cost from tokens; verify in `go.test.ts`
- [ ] 2.2 Environment, arguments and cost of a Go turn; verify in `agent.test.ts`, including that no Claude credential and no Claude model reaches a Go turn
- [ ] 2.3 Provider per step, fallback without a key, sessions per provider, Go holds, reporting; verify in `orchestrator.test.ts`
- [ ] 2.4 `nooted-runner go-key`; verify in `cli.test.ts`

## 3. Console

- [ ] 3.1 Provider, Go models and Go usage on the Agent page; verify in `agent-page.spec.ts` and look at the pictures in light and dark, wide and phone
- [ ] 3.2 Continue with Claude on the request page; verify with a browser test as admin and member, and look at the pictures

## 4. Together

- [ ] 4.1 `apps/runner/scripts/go-check.ts`, tried against a stub only
- [ ] 4.2 README and `docs/runner-container.md`; verify by reading them against the specs
- [ ] 4.3 `pnpm typecheck`, all unit tests and the browser tests
- [ ] 4.4 With the owner's key and OK: `go-check.ts` against OpenCode (check 18), then the same small request on DeepSeek
