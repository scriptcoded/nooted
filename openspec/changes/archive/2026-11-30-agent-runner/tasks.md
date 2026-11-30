# Tasks

## 1. Package scaffold, config, state, logging

- [x] 1.1 Create `apps/runner` (`@nooted/runner`, bin `nooted-runner`, scripts `start`, `test`, `typecheck`, tsconfig like the server's), add deps (`@modelcontextprotocol/sdk`, `hono`, `@hono/node-server`, `playwright-core`, `yaml`, `zod`), add the `COPY apps/runner/package.json` line to the Dockerfile; verify `pnpm install`, root `pnpm typecheck` and `docker build` context assumptions (frozen lockfile) still hold
- [x] 1.2 Implement the config loader (zod, strict keys, absolute existing git repo paths, defaults for ports/limits/debounce) and the atomic state store (tracked requests, per-project watermark, schema version); verify unit tests for valid/invalid configs and for write/reload/crash-mid-write behaviour
- [x] 1.3 Implement per-request logging to the log directory with redaction of tokens and env values, and the single spawn wrapper used for all external binaries (injectable for tests); verify tests that redaction works and the wrapper can be faked

## 2. Nooted access

- [x] 2.1 Implement the file-backed OAuth provider and `login` (dynamic client registration, PKCE, ephemeral loopback redirect, scopes exactly `feedback.read feedback.write feedback.collaborate`, owner-only token file, refresh handling); verify tests against a fake authorization server and a manual check of file mode
- [x] 2.2 Implement the Nooted client wrapper over the MCP SDK (`list_projects`, `list_changes` paging, `get_feedback` pass-through of content blocks, `add_comment`, `upload_attachment`, `set_preview_url`, `set_feedback_status`) with typed results parsed from `structuredContent`; verify tests against a fake MCP server and that a failed refresh surfaces a distinct "run login" error

## 3. Process, manifest and tunnel plumbing

- [x] 3.1 Implement the manifest loader (yaml + zod, read from the main checkout, clear field-level errors) and `NOOTED.md` loader; verify tests for valid, invalid and absent files and for ignoring a worktree's copy
- [x] 3.2 Implement the process manager (spawn `sh -c` as process-group leaders with isolation env, capture output to the request log, kill the whole group, readiness polling with timeout) and the slot/port allocator; verify tests that kill reaps grandchildren, readiness success and timeout, and slots are freed only after teardown
- [x] 3.3 Implement the tunnel manager (spawn `cloudflared tunnel --url`, parse the `trycloudflare.com` URL, restart on exit and report the new URL); verify with a stub script that prints a URL, exits, and restarts

## 4. Git and worktrunk

- [x] 4.1 Verify `wt switch -c --no-cd --no-hooks` and its JSON/`wt list --format json` output on the installed version, then implement the worktree manager (fetch, local-vs-remote default-branch check, create `nooted/<short-id>`, remove with `-D --foreground --no-hooks`); verify tests with real `wt` in temp repos (skipped when `wt` is absent)
- [x] 4.2 Implement git helpers: snapshot commit of all worktree changes, tip and clean checks, changed paths since the merge base, `git push` of the default branch without force; verify tests in temp repos including a bare remote and a rejected push

## 5. Agent session and tools

- [x] 5.1 Implement the Claude driver: argument building (session id/resume, model, permission mode `dontAsk`, per-phase allow/deny lists, strict MCP config, appended prompt), scrubbed environment (no SSH agent, tokens, empty credential helpers), JSON result parsing (session id, text, cost, error), turn timeout; verify tests with a stub `claude` that records args/env, including that no push credentials leak and that the flags are accepted by `claude --help` output
- [x] 5.2 Implement the system prompt assembly (runner rules, `NOOTED.md`, isolation facts, phase text for triage/discussion/implementation) with snapshot tests of the rendered text
- [x] 5.3 Implement the loopback tool endpoint (Hono + SDK transport, per-session secret mapped to one request, tools `read_request`, `comment`, `screenshot`, refusing unknown secrets) and the screenshot module (origin check against the session preview, viewport and height caps, size-limited encoding, upload, attachment id); verify tests for scoping, wrong secret, other-origin refusal, size fallback, and that no privileged tool is listed

## 6. Orchestration and release

- [x] 6.1 Implement the orchestrator core: polling with watermark, request tracking, per-request state machine (triage, discussion, implementing, review, needs_attention, done), concurrency limit and queue, debounce and in-turn comment queueing, silent-turn fallback comment, in-progress-as-go rule, needs-attention behaviour; verify tests with fake Nooted, fake agent and fake worktree/proc layers covering each transition and "comment says go does nothing"
- [x] 6.2 Implement the implementation/review loop: start preview (requires checks, install, setup, start, ready), open tunnel and set the preview URL, run agent turns, snapshot commit and reviewed SHA, summary comment guarantee; verify tests with fakes that a failed preview step lands in needs-attention with a comment
- [x] 6.3 Implement release: gates (approved now, no running turn, tip == reviewed SHA, clean tree), protected-path check with project extras, manifest tests, dry-run, `wt merge --no-hooks`, push with one retry, `push_pending` state, mark done, comment, teardown; verify tests for each gate failure (state back to In progress with comment), protected file refusal, conflict, rejected push, dry-run no-op, and successful release against temp repos with a bare remote
- [x] 6.4 Implement teardown and recovery (done/dismissed handling, process kill, wt remove, slot release; restart behaviour per state including no preview for approved and `push_pending` retry); verify tests simulating restarts in each state

## 7. CLI and onboarding

- [x] 7.1 Implement the CLI (`login`, `run [--dry-run]`, `status`, `adopt <item>`, `--config`) with graceful shutdown that leaves state consistent; verify tests for argument handling, `status` output and SIGTERM during a turn
- [x] 7.2 Implement `init <project>`: onboarding agent restricted to reading the repo and writing the two files, then validate by booting a preview in a throwaway worktree; verify tests with a stub agent that writes a manifest, and a failing manifest reporting the log path

## 8. Docs and integration

- [x] 8.1 Document the runner in the README (prerequisites, config example, login, `init`, running, dry-run, safety model and its limits, the status-based go-ahead, a sample `.nooted/preview.yml` and `NOOTED.md`); verify every documented command and config key exists in the code
- [x] 8.2 End-to-end check with stubs: a fake `claude` that comments and edits a file, a stub `cloudflared`, a temp repo with a bare remote and a fake Nooted; walk new request -> triage -> go -> review -> approve -> release and assert the commit lands on the remote default branch, status is Done and everything is torn down; verify `pnpm typecheck` and `pnpm -r test` pass with `wt`, `claude` and `cloudflared` absent from PATH (real-`wt` tests skip)

## Workflow follow-up

- Run one real request on a throwaway repo with `--dry-run` first, then without it.
- Archive the change after that real run.
