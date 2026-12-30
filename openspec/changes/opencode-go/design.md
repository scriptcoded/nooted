# Design

## Context

See `proposal.md`. Every turn is `claude -p` (`agent.ts`); which model and which model variables it gets is decided in `models.ts`. The runner learns a project's settings from `list_changes` and reports plan usage through `sync_usage`.

Checked on 2026-12-30:

- Claude Code is pointed at Go with `ANTHROPIC_BASE_URL=https://opencode.ai/inference/go/anthropic` and the key in `ANTHROPIC_AUTH_TOKEN` (opencode.ai/docs/console/harnesses/claude-code/). The service translates the Anthropic format for DeepSeek, whose own API there is chat-completions.
- `deepseek-v4.1-flash` takes text and images. Per million tokens: input $0.15, cached input $0.003, output $0.60; twice that Monday to Friday 01:00-04:00 and 06:00-10:00 UTC.
- `GET https://opencode.ai/inference/go/v1/usage` with `Authorization: Bearer <key>` answers `{ usage: { rolling, weekly, monthly } }`, each with `status` (`ok` or `rate-limited`), `percent` and `resetsAt`. 401 for a bad key, 403 without a Go subscription.
- DeepSeek V4.1 Flash needs the **Global** region allowed in the OpenCode workspace's privacy settings.
- OpenCode states zero data retention for DeepSeek "valid through December 31, 2026", renewed monthly. No renewal beyond that date was published on 2026-12-30.

## Decisions

**Provider is a project setting, `opencode_go` by default.** Migration 015 adds `provider`, `go_triage_model` and `go_work_model` to `projects`, so existing projects move too. Claude's two model settings stay as they are and are what a request uses when it is on Claude. `GO_MODELS` in `@nooted/shared` is the list of Go models with their prices; adding a model is one entry there.

**Without a Go key the runner uses Claude.** Projects start on Go before anybody has entered a key, and work must not stop. So a project on Go on a runner without a key runs on Claude, exactly as before this change: Claude's models, limits and sign-in. The runner logs it once per project, and the Agent page says that there is no key and which command enters it. A key that is there but refused, or a Go limit, never falls back: the step fails or waits, because moving work to the Claude plan by itself is what "no automatic switching" rules out. The key is read before every step, so entering it needs no restart.

**The key** is in `<config dir>/opencode-go.key`, mode 0600, written by `nooted-runner go-key` (hidden input, or a line piped in; `go-key remove` deletes it). The command asks OpenCode for the usage first and saves nothing when the key is refused. The key is given only to Claude Code's process environment, never to `--settings` (which is visible in the process list), never to preview commands, and it is redacted from the logs.

**A Go turn's environment** (`models.ts`, `agent.ts`):

- Every `ANTHROPIC_*` variable, the cloud provider credentials and switches, and `CLAUDE_CODE_OAUTH_TOKEN` are removed from the inherited environment.
- `CLAUDE_CONFIG_DIR=<state dir>/claude-go`: no Claude sign-in, user settings or user `CLAUDE.md` is read there, and Go sessions are kept there.
- `--settings` sets the base URL again and blanks `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, custom headers and the cloud provider switches, so that a repository's settings file can't send the key or the work elsewhere.
- Every alias (opus, sonnet, haiku, the small model, subagents) means the turn's Go model: Go also sells Claude models, which must not be picked.
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, so that no telemetry or update call goes to Anthropic.

**A session belongs to one provider.** A transcript can't be resumed across the two settings folders or models. When a request's provider differs from that of its session, the next turn starts a new session, and its prompt says that earlier work is on the branch. This covers Continue with Claude, a changed project setting, and a key entered or removed.

**Cost** of a Go turn is counted by the runner from the tokens Claude Code reports per model (`modelUsage`, which includes subagents), or from the usage of the single messages when a turn ends without a result. Cache writes count as input. A turn that starts or ends in peak hours is counted at the peak price. `--max-budget-usd` is left out on Go: Claude Code would price an unknown model wrongly and stop far too early. The limit per request is checked before each turn, and a turn is bounded by its time limit.

**Go's limits.** Before a step the runner reads the usage (shared for 30 s). A window at 90% or more, or `rate-limited`, holds the step until its reset; with several, the latest. New hold reasons `go_five_hour`, `go_weekly` and `go_monthly`, so that the request page can word them without speaking of pacing. "Run anyway" works as for Claude. A held step whose reason belongs to the other provider is looked at again at once. A usage that can't be read holds nothing.

**Reporting.** `sync_usage` takes `go: { key: ok | missing | rejected, usage }`, stored with the project. The runner sends it only to a server that names a provider.

**Continue with Claude** is a request-level flag (`feedback_items.claude_at`). `POST …/continue-with-claude` (admins; only on a project on Go, on a request that is New or In progress) sets it and adds the comment "Continue with Claude.", which is what makes the runner act, as "Try again" does. `list_changes` names the flagged items in `agent.claudeItems`, so no activity clock is needed. It is not offered while the runner has no key, and it can't be undone for that request. It does not start work on a New request: only Start work does.

## Risks / Trade-offs

- [DeepSeek's zero retention is stated only through 2026-12-31] → The owner checks the statement before relying on it in 2027; Claude can be chosen per project.
- [Not tried with a real turn: the Anthropic translation for DeepSeek, images in tool results, tool use, the result's `modelUsage` for a model Claude Code doesn't know] → `apps/runner/scripts/go-check.ts` checks them with the owner's key before Go is used (check 18).
- [Agent code runs as the runner's user and can read the key, from the file or its own environment] → As with the other sign-ins; stated in the README.
- [A single Go turn has no cost stop of its own] → Its time limit, Go's own limits, and "Use balance" being off by default.
- [With no key, work runs on the Claude plan that this change meant to spare] → Said in the log and on the Agent page.

## Migration Plan

Migration 015 adds the columns with defaults. Older server code ignores them. Update the server and the runner, run `nooted-runner go-key`, run the check script, and allow Global under the OpenCode workspace's Regions. Rolling back is choosing Claude per project.

## Real turn (check 18, open)

Needs the owner's key and OK. `node apps/runner/scripts/go-check.ts` runs an implementing turn and a resumed one in a scratch repository through the real driver and tool server, behind a proxy that lets only opencode.ai through and notes every host asked for. It checks that the model reads a number that is only in an image, edits, takes a screenshot, uses a subagent, is refused `git push`, resumes, uses only DeepSeek, and that the cost is counted and the key appears nowhere. It has only been run with `--stub`, where a stand-in for `claude` plays the model: that shows the script works, not that Go does.

## Real turn (task 4.4, first part, 2026-12-30)

`go-check.ts` passed every check on DeepSeek V4.1 Flash: only that model, only opencode.ai, the key in no log, image read, subagent used, session resumed, $0.008 at Go's prices. Under the runner's own system prompt the model never attempts `git push`, so the refusal is checked with a short test prompt in its place; with it the push was attempted and denied, and the remote did not change. A real request on DeepSeek is still open.
