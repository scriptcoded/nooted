# Proposal

## Why

Nooted now lets a person and an agent talk about a change request, show screenshots and a preview link, and gate shipping behind a human Approve (see the archived `agent-collaboration-api`). Nothing yet acts on any of it: a person still has to start an agent, set up a worktree and a dev server, expose a preview, and merge by hand. A runner on the user's workstation can do all of that for each request, while keeping the one irreversible step (releasing) in deterministic code that only a human approval can trigger.

## What Changes

- New workspace package `apps/runner` (`@nooted/runner`, command `nooted-runner`), a long-running process on the user's workstation. Commands: `login`, `init <project>`, `run` (with `--dry-run`), `status`, `adopt <item>`.
- The runner is an OAuth MCP client of Nooted with the `feedback.read feedback.write feedback.collaborate` scopes, polling `list_changes` for each configured project.
- Per request it runs a **lifecycle it owns**: triage (read-only agent replies by comment), discussion (each human comment resumes the same Claude session), implementation after a human sets the request to In progress in the console, review (agent summary with screenshots, preview link), and release only after a human Approve.
- Each request gets its own **git worktree** (via worktrunk), port slot, dev server, **Cloudflare quick tunnel** and Claude session; several run in parallel; everything is torn down when the request ends.
- The target app is described **in its own repo**: `.nooted/preview.yml` (commands, readiness, isolation env) and prose `NOOTED.md`, which is always given to the agent. `nooted-runner init` has an agent propose both for human review.
- The agent talks to Nooted only through a **per-session local MCP endpoint** hosted by the runner (`read_request`, `comment`, `screenshot`), scoped to its one request. It never holds the OAuth token and has no tool for status, approval, preview or release.
- **Release is done by the runner, never the agent**: after re-reading the item and checking gates (approved, reviewed commit unchanged, protected files untouched, optional tests, repo state), it runs `wt merge --no-hooks`, pushes the default branch, marks the request done and comments the result.

## Capabilities

### New Capabilities
- `runner-setup`: configuration file, login and token storage, commands, local state, logs.
- `runner-workflow`: how a request moves through triage, discussion, implementation, review and release; polling, concurrency, recovery, teardown.
- `runner-preview`: the repo manifest and `NOOTED.md`, onboarding with `init`, worktrees, port slots, dev servers, quick tunnels.
- `runner-agent-session`: how Claude is launched and restricted, what the agent is told, and the local tools it gets, including screenshots.
- `runner-release`: the gates and protections around merging and pushing.

### Modified Capabilities

None. The Nooted server is used as built; no server change is needed.

## Impact

- **New code**: `apps/runner` (Node 26, native type stripping like the server). Dependencies: `@modelcontextprotocol/sdk`, `hono` and `@hono/node-server` (local tool endpoint), `playwright-core` (screenshots), `yaml`, `zod`.
- **Repo plumbing**: `Dockerfile` gains a `COPY apps/runner/package.json` line so `pnpm install --frozen-lockfile` still matches the lockfile (the image does not run the runner); CI's `pnpm typecheck` and `pnpm -r test` cover it, with tests skipping when `wt`, `claude` or `cloudflared` are absent; README gains a runner section.
- **Workstation requirements**: `claude` (logged in), `wt` (worktrunk), `git`, `cloudflared`, and Chromium for Playwright.
- **Security posture**: the agent runs as the user on their machine. The design adds layers (trusted manifest, scrubbed git credentials, tool allow/deny lists, runner-only release, protected paths) but is not a sandbox; this is stated, not hidden.
- **Out of scope**: hosting the runner remotely or in Kubernetes, Cloudflare named tunnels, multiple users per runner, running without worktrunk, a Claude sandbox profile, a runner UI in the console.
