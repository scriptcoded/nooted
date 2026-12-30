# Proposal

## Why

Nooted only says whether the preview link answers: connecting, ready or not responding. A dev server that dies after it has started goes unnoticed, so the link stays "ready" for a preview that is broken, and the only way to get it back is to write a comment, which starts a new agent turn and, in review, a new round.

## What Changes

- A request's preview has one state: Not started yet, Starting, Running, Restarting, Crashed or Stopped. It replaces the link status (connecting, ready, not responding).
- The runner notices a dev server that exits or stops answering, and restarts it by itself, at most 3 times in 10 minutes.
- Anyone on the project can press Restart preview. The request page asks Nooted, and the runner picks it up on its next poll, in about 5 seconds, also while the agent is working.
- The agent's session gets a `restart_preview` tool.
- Admins see the last log lines of a crashed preview.
- A restart is not a comment or a status change: it withdraws no approval and starts no round.
- The preview stays open while the agent works.
- A runner that stops or goes silent no longer leaves its previews looking like they run.

Not in this change: restarting from the preview's report bar, a full log view or live log, restarting the tunnel as its own action, watching the public address after it has answered, fixed preview addresses, and notifications about crashes.

## Capabilities

### New Capabilities

- `preview-status`: the preview's states, who reports them, asking for a restart, and who sees the log lines.

### Modified Capabilities

- `feedback-approval`: the preview URL's status becomes the preview state.
- `mcp-server`: a `set_preview_state` tool, and `list_changes` carries restart requests.
- `runner-preview`: crash detection, restarts and state reports.
- `runner-agent-session`: the `restart_preview` tool.
- `request-status`: the wording and actions for preview states. Introduced by `quiet-ui`.
- `request-page`: state, Restart button and log lines. Introduced by `quiet-ui`.

Archive `quiet-ui`, `preview-domain` and `agent-activity-indicator` before this change.

## Impact

- `apps/server`: a migration (the next free number) with a `request_previews` table, a restart route, `set_preview_state`, `list_changes`, request detail, digest.
- `apps/runner`: orchestrator, preview runner, session tools, allowed tools, Nooted client, system prompt, fake Nooted.
- `packages/shared`: `request-status.ts`, preview state names.
- `apps/web`: request page. `packages/sdk/e2e`: request page tests and seeds. `README.md`: the tool table.
- No new dependencies or permissions.
