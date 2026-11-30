# Design

## Context

See proposal.md for motivation. Facts the design rests on (checked on this machine):
- Nooted's MCP surface is what `agent-collaboration-api` built: `list_projects`, `list_changes` (since + cursor, per project), `get_feedback` (digest with the thread and images), `add_comment`, `upload_attachment`, `set_preview_url`, `set_feedback_status` (never `approved`). Approval is withdrawn by the server when an agent comments or changes the preview after it.
- Worktrunk (`wt` 0.83): `wt switch -c <branch> [-b base] --no-cd --no-hooks`, `wt merge` squashes and rebases onto the default branch, fast-forwards the **local** default branch and removes the worktree, and **does not push**; `wt remove [-D] --foreground`; `--format json` exists on several commands. Repo-defined hooks run unless `--no-hooks`.
- Claude Code 2.1: `-p`, `--output-format json`, `--session-id`, `--resume`, `--append-system-prompt`, `--mcp-config` with `--strict-mcp-config`, `--permission-mode` (incl. `dontAsk`, `plan`), `--allowedTools`/`--disallowedTools`, `--model`, `--max-budget-usd`. A session is stored per working directory, so a resumed turn must run in the same directory.
- The monorepo is pnpm with `apps/*` and `packages/*`; the server runs `.ts` directly (erasable syntax only, `.ts` import extensions). `playwright-core` 1.64.1 and `@modelcontextprotocol/sdk` 1.32.2 are already in use. The Dockerfile copies explicit `package.json` files before `pnpm install --frozen-lockfile`.

## Goals / Non-Goals

**Goals:**
- A person drives a change entirely from Nooted: discuss, say go, review a live preview, approve.
- The irreversible step is deterministic code behind a human approval; the agent cannot reach it.
- Several requests in parallel without stepping on each other; survive restarts.

**Non-Goals:**
- A sandbox. The agent runs as the user; the layers below reduce what a confused or manipulated agent can do, they do not make it harmless. A Claude sandbox profile is a follow-up.
- Remote or multi-user hosting, named tunnels, a console UI for runner state.

## Decisions

**One process, state machine in code, agent only does turns.** The runner owns states (`triage`, `discussion`, `implementing`, `review`, `releasing`, `needs_attention`, `done`) and transitions; the agent is invoked for a turn and told which phase it is in. Alternative: let a long-lived agent decide when to start, push, etc. Rejected: it puts transitions inside the prompt-injection surface.

**Go-ahead is a human status change, not a comment convention.** `list_changes` reports status as a structured field; only console members (and, by design, not the runner or agent) can set In progress. Parsing `/go` out of free-text digests would be fragile and spoofable by anything that can write text into a thread. Approved→In progress (withdrawal) is harmless: the runner interprets In progress as "go" only in `triage`/`discussion`.

**Worktree at first sight, preview at go.** Claude sessions are keyed by directory, so triage and implementation must share a cwd for `--resume` to work. A worktree is cheap; the dev server, tunnel and DB setup are the expensive parts and wait for go. A cap on tracked requests bounds disk use; extra requests wait without a worktree.

**Branch `nooted/<short-id>`, created with `wt switch -c --no-cd --no-hooks`.** `--no-hooks` stops repo hooks from running arbitrary commands at the runner's behest; install and setup come from the manifest instead. The worktree path is read from structured output (`--format json` or `wt list --format json`; the first task verifies which works on this version). Before creating, the runner fetches and requires the local default branch to equal the remote's; otherwise it comments and waits, since `wt merge` fast-forwards the local branch and a divergence would make the later push fail.

**The manifest is trusted only from the main checkout.** `.nooted/preview.yml` and `NOOTED.md` are read from the configured repo path, never from a worktree, so an agent cannot change what the runner executes on the workstation by editing them. They are also protected paths for release. The manifest's commands run through `sh -c` as process-group leaders with the isolation env (`NOOTED_SLOT`, `NOOTED_PORT`, `NOOTED_ITEM`).

**Ports and slots.** A slot is the lowest free integer; the port is `portBase + slot` from a configured range (default 4900-4999, to stay clear of other projects' ports). A slot is freed only after teardown completed, so a late teardown can't collide with a new preview.

**The agent reaches Nooted only through a runner-hosted tool endpoint.** The runner starts one loopback HTTP MCP server (Hono + the SDK's web-standard transport) and gives each session a URL containing a random secret mapped to one request id. Tools: `read_request` (proxies `get_feedback`, images included), `comment`, `screenshot`. Passed with `--mcp-config` and `--strict-mcp-config`, so nothing from the user's own Claude config (including their Nooted MCP connection with write scope) leaks in. Alternative: hand the agent the OAuth token or a stdio bridge. Rejected: it would give the agent set_feedback_status and set_preview_url, and cross-request access.

**Screenshots are runner-side.** `screenshot` accepts a path or URL, checks the origin against the session's preview (local port or tunnel host), drives a shared Chromium via `playwright-core` (same install hint as the server), encodes to at most 2 MB (PNG, falling back to JPEG at lower quality), calls `upload_attachment` and returns the id. The agent never handles base64 and cannot screenshot arbitrary internal sites.

**Permission layers for the agent.** (1) `--permission-mode dontAsk` with explicit `--allowedTools`: triage = read-only tools plus the session tools; implementation adds edit tools and ordinary dev commands in the worktree. (2) `--disallowedTools` for `git push`, `git remote`, `wt`, `gh`, `ssh`, `curl`/`wget` to hosts other than the preview, and package publish commands. (3) Environment scrub for the agent process: no `SSH_AUTH_SOCK`, no `GH_TOKEN`/`GITHUB_TOKEN`, `GIT_TERMINAL_PROMPT=0`, `GIT_SSH_COMMAND=false`, and git config overrides via `GIT_CONFIG_COUNT/KEY/VALUE` that empty `credential.helper`, so even an indirect `git push` has no credentials. Deny lists on shell commands are bypassable; the env scrub and the runner-only release are what actually hold. The first implementation task verifies each flag against `claude --help` and the allow/deny pattern syntax with a stub.

**Every agent turn is reviewed through a commit.** After an implementing turn the runner stages and commits everything in the worktree to the branch and records the SHA as the `reviewedSha`; it makes sure the thread has an agent comment with the SHA (posting the agent's final message if the agent did not comment). Release requires tip == `reviewedSha` and a clean tree, so what the person approved is what ships. The server separately withdraws approval on any agent comment or preview change after approval.

**Release procedure, all in the runner.** Re-read item → gates (approved, no running turn, tip == reviewedSha, clean) → protected-path diff against the merge base → manifest `test` → (dry-run stops here) → `wt merge --no-hooks --format json` → `git push <remote> <default>` (no force, one retry on a transient failure) → `set_feedback_status done` → comment with the commit id → teardown. A gate failure sets In progress, comments, and returns to `review`. After `wt merge` but before a successful push, state is `push_pending`, so a restart retries the push and nothing else. Dry-run records the simulated release in state so it is not re-posted every poll.

**Polling and handled-comment watermark.** The runner keeps per-project `since` (activity time and id cursor from `list_changes`). For tracked requests, a human comment is "new" when the latest comment author kind is `user` and its time is after the request's `handledCommentAt`; the debounce window (default 8 s) batches bursts. Reading the thread text for the agent comes from `read_request` at turn start, so the runner never parses digests.

**Recovery.** State is a JSON file (atomic write via temp + rename) containing each request's state, branch, worktree path, session id, slot, reviewedSha, handledCommentAt, cost. On start the runner verifies worktrees and branches, kills nothing it did not start (processes are re-created, not adopted), restarts previews for `implementing`/`review`, and goes straight to release for `approved`/`push_pending` without a preview, because a new tunnel URL would make the server withdraw the approval (preview change is agent activity).

**Auth.** The runner uses the MCP SDK's OAuth client helpers with a file-backed provider (tokens at `~/.config/nooted-runner/auth.json`, mode 0600), loopback redirect on an ephemeral port, scopes set explicitly (Nooted's default grant excludes `feedback.collaborate`). `login` is the only interactive command; a refresh failure stops the run loop with an instruction.

**Package shape.** `apps/runner`, bin `nooted-runner`, TypeScript run directly like the server. Modules: `config`, `state`, `auth` and `nooted-client`, `procs` (process groups, readiness), `tunnel`, `manifest`, `git` and `worktree` (wt wrapper), `agent` (claude driver, prompts, permissions), `tools` (session endpoint, screenshots), `orchestrator`, `release`, `cli`. External binaries (`claude`, `wt`, `cloudflared`, `git`) are called through one small spawn wrapper that tests replace with fakes or stub scripts, so CI needs none of them.

**`init`.** Runs the agent in the main checkout with a read/write-only-these-two-files permission set (it may read the repo and write `.nooted/preview.yml` and `NOOTED.md`), then validates by creating a throwaway worktree, running the manifest to readiness and tearing it down.

## Risks / Trade-offs

- [Agent runs as the user; deny lists are bypassable] → Credentials scrubbed from its environment, release is runner-only and gated on a reviewed SHA, protected paths, human approval; the doc says plainly this is not a sandbox.
- [Prompt injection through request notes, thread text or the page being screenshotted] → The agent has no privileged tools; only a human status change starts work and only a human Approve releases; code review happens on the preview and the diff the person sees.
- [Approved work is invalidated by agent activity (server withdraws approval)] → Intended. The runner never touches the preview or comments for an approved request except to release.
- [`wt` flags or output formats differ from what was checked] → First worktree task verifies `--format json` and `--no-cd` behaviour on 0.83 and wraps it behind one function; tests use real `wt` in temp repos and skip if absent.
- [Quick tunnel URLs change on restart; cloudflared quick tunnels have no SLA] → Restart handler re-sets the URL; acceptable for personal previews; named tunnels are a later change.
- [Dev servers and DBs consuming the workstation] → `maxActive` limit (default 2 in implementation), per-turn and per-request limits, teardown on done/dismissed.
- [Local default branch drifts from remote] → Refuse to create worktrees until it matches; release does a final fetch and lets `wt merge` rebase, failing safely on conflict.
- [Preview commands run on the host] → They come from the trusted main-checkout manifest, not the agent, and run only for tracked requests of configured repos.

## Migration Plan

Additive: a new package, one Dockerfile line, a README section. No server or database change, and nothing runs until the user starts `nooted-runner run`. Rollback is not running it; leftover worktrees are ordinary `nooted/*` branches removable with `wt remove`.

## Open Questions

- Whether `--max-budget-usd` is per turn or cumulative is checked against the CLI when implementing; the runner's own cumulative accounting (from each turn's reported cost) is authoritative either way.
- Whether `claude -p` JSON output's cost field name is stable across versions; parse defensively and treat a missing cost as zero with a log warning.
