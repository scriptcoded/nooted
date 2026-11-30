# Proposal

## Why

When the runner is working on a request, nothing in Nooted says so. The thread only changes when the agent comments, and a turn, a preview boot or a test run can take minutes, so a person cannot tell "working", "waiting for me", "stuck" and "runner is not even running" apart. They need a live indicator on the request, and in the list, that says what the agent is doing right now.

## What Changes

- The runner reports each tracked request's **activity** to Nooted: one of a small fixed set of states (`queued`, `thinking`, `implementing`, `starting_preview`, `testing`, `releasing`, `waiting`, `needs_attention`), a short runner-written detail line, and when the state began. It re-sends it every 20 seconds as a heartbeat and clears it when the request ends.
- New MCP tool **`set_agent_activity`** (behind `feedback.collaborate`) is how the runner reports it. The coding agent itself never has it: the runner's per-session tools are unchanged.
- Activity is **not request activity**: it lives in its own table, does not touch `updated_at`, does not appear in `list_changes`, does not withdraw an approval and does not count as a comment.
- An entry with no heartbeat for **60 seconds is stale**: the console shows "runner not responding, last seen …" and never shows a stale entry as working.
- The console shows an **indicator on the request page** (a banner with a spinner for working states, the detail line and elapsed time) and a **chip per request in the list**, and both refresh on their own within seconds, without reloading.

## Capabilities

### New Capabilities
- `agent-activity`: the activity states, how the runner reports them, freshness, and how the console shows them.

### Modified Capabilities
- `mcp-server`: the tool list gains `set_agent_activity`.
- `runner-workflow`: the runner reports its activity and clears it.

## Impact

- **Server** (`apps/server`): migration `006_agent_activity` (new table), repo methods, the MCP tool, activity in the console item-detail and item-list responses with a server-computed `stale` flag.
- **Web** (`apps/web`): an activity banner and chip, polling while there is fresh activity.
- **Runner** (`apps/runner`): `setAgentActivity` on the Nooted client, the orchestrator reports transitions and heartbeats and clears on teardown.
- **Docs**: README tool list and runner section; the tool-inventory test (10 tools).
- **Out of scope**: a percentage (the work has no knowable length), streaming the agent's tool calls, push (SSE) instead of polling, and notifications.
