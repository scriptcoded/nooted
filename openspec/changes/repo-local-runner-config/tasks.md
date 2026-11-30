# Tasks

## 1. Global config and repo settings

- [x] 1.1 Extend `config.ts`: `repos`, `origins`, `maxCostLimitUsd` (default 20), keep old-style `url` + `projects[]` working (old `url` becomes an implicit trusted origin), strict keys, absolute existing git repo paths; verify tests for new shape, old shape, unknown keys, relative and non-git paths
- [x] 1.2 Add `repo-config.ts`: strict zod schema for `.nooted/runner.yml` (`url`, `project`, `model`, `costLimitUsd`, `protectedPaths`, `remote`) and a loader that reads the COMMITTED file from the default branch (remote-tracking first, local fallback) through the Spawner/git helpers, never the working tree or a worktree; verify tests in temp repos: valid, unknown key, uncommitted edit ignored, worktree copy ignored, committed change picked up
- [x] 1.3 Add the project resolver and registry (`projects.ts`): merge global entry and repo settings with precedence, trusted-origin check (exact scheme+host+port), tighten-only rules (built-ins always kept, cost clamped to ceiling, remote must exist), per-project skip with precise messages, "nothing configured" error, re-resolution at request start; verify table-driven tests for every rule and message

## 2. Per-origin sign-in

- [x] 2.1 Make auth storage per origin (`<configDir>/auth/<encoded-origin>.json`, 0600, atomic) with an origin encoder/decoder, and adopt a legacy `auth.json` for the old config's trusted `url` on first run; verify tests for encoding round trip and collisions, migration, and that an untrusted legacy origin is left untouched and reported
- [x] 2.2 Add the client registry (lazy `{provider, client}` per origin, per-origin `ok`/`needs_login` status cleared on success) and update `login [origin-or-project]` (single trusted origin by default, asks when several, accepts a project id or name, reminds when the origin is not in `origins`); verify tests with two fake Nooted servers: separate tokens, one origin needing login while the other works, login output for untrusted origins

## 3. Orchestration wiring

- [x] 3.1 Bump state to version 2: `origin` on tracked requests, composite request key and per-project watermark key, migration from version 1 (stamp with the old config's `url`, refuse clearly when ambiguous), and `status` showing origin; verify tests for migration, key collision (same item id on two origins), and the version guard
- [x] 3.2 Rewire `orchestrator.ts`, `runtime.ts`, `tools.ts`, `screenshot.ts` usage and `release.ts` to resolve client and settings per request through the registry (model, cost limit, protected paths, remote, per-session client for `read_request`, `comment` and screenshot upload, release `readStatus`), with per-origin failure isolation (a `needs_login` origin's projects are skipped without stopping the runner) and redaction across all origins' token files; verify tests: two origins at once, one needing login, per-request settings applied, tool sessions use their own origin's client, redaction covers both token files
- [x] 3.3 Protected paths for release use built-ins plus extras from settings, extras only add, and `.nooted/runner.yml` edits block release; verify tests for each scenario in the release delta

## 4. Init, docs and end-to-end

- [x] 4.1 Extend `init` to propose `.nooted/runner.yml` (allowed path list, prompt, reminder that `url` must be in `origins` and the file must be committed to the default branch to take effect); verify init tests with a stub agent writing all three files and one writing an unexpected file
- [x] 4.2 Update the README "Agent runner" section (new config shape with `repos`, `origins`, `maxCostLimitUsd`; example `.nooted/runner.yml`; trust rules and why origins are an allowlist; per-origin login; migration notes for old config, `auth.json` and `state.json`); verify every key and command documented exists in the code
- [x] 4.3 End-to-end check with stubs: two fake Nooted instances, two repos with committed `.nooted/runner.yml`, one request each walked through release, one repo with an untrusted `url` skipped, one origin needing login while the other completes; verify `pnpm typecheck` and `pnpm -r test` pass, including with `wt`, `claude` and `cloudflared` absent from PATH (real-`wt` tests skip)

## Workflow follow-up

- Try it for real with two repos pointing at two Nooted instances, in `--dry-run` first.
- Archive the change after that real run.
