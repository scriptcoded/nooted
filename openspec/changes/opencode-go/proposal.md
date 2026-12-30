# Proposal

## Why

The runner shares one Claude plan with the people who use it. OpenCode Go is a second, cheap plan that Claude Code can be pointed at, so the runner's work can move there and leave the Claude quota alone.

## What Changes

- **Provider per project**, in Project settings > Agent: Claude or OpenCode Go. All projects, existing and new, start on OpenCode Go, with DeepSeek V4.1 Flash for all phases.
- **Same Claude Code, other address.** Tool limits, screenshots and sessions stay. Go turns have their own settings folder, so the Claude sign-in is never sent to OpenCode.
- **The key** is typed into `nooted-runner go-key` on the runner's computer and kept in a file only its owner can read.
- **Without a key** the runner uses Claude, and the Agent page says so.
- **Go's own limits:** its 5-hour, weekly and monthly usage is read from OpenCode and shown on the Agent page. Work waits at 90%, without weekly pacing. A Claude limit doesn't hold Go work, or the other way round.
- **Cost limit per request** is counted from tokens and Go's listed prices.
- **Continue with Claude:** an admin can move one request to Claude when DeepSeek gets stuck. It starts a new session that reads the thread again.

Not in this change: other agents than Claude Code, automatic switching between providers, Kimi, moving a request back from Claude, `nooted-runner init` on Go, and a separate user for agent code.

## Capabilities

### New Capabilities

- `agent-provider`: the provider of a project, the Go key, and continuing a request with Claude.

### Modified Capabilities

- `projects`: provider and Go model settings.
- `mcp-server`: the change feed carries the provider; `sync_usage` takes Go's figures.
- `runner-agent-session`: sessions, environment and cost on Go.
- `usage-limits`: Go's limits.
- `request-page`: Continue with Claude.

## Impact

- Builds on `usage-limits` and `pause-and-models`.
- `apps/server`: migration 015, `list_changes`, `sync_usage`, project routes, one feedback route.
- `apps/runner`: a Go module, agent driver, models, orchestrator, CLI.
- `apps/web`: Agent page, request page.
- A runner that is not updated ignores the provider and keeps using Claude.
