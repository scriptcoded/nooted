# Proposal

## Why

Two people share one Claude plan. An admin needs to stop the agent from taking on more work without killing what it is doing, and to choose which model does which part of the work. Members also see project settings they can't change.

## What Changes

- **Pause:** admins get one button that pauses agent work for the whole Nooted. A running step finishes. New steps are held with the reason "paused" until an admin resumes. Everyone sees that work is paused and who paused it.
- **Models:** each project has two settings, one for the time before work starts (default Sonnet) and one from In progress (default Opus). The only choices are Sonnet and Opus.
- While building, the agent may hand parts of the work to subagents, which always run on Sonnet. No part of a session uses Haiku, including Claude Code's own helpers and background calls.
- The setting in Nooted wins over `model` in `.nooted/runner.yml` and in the runner config. Those keys are still accepted.
- The runner learns both from the `list_changes` answer it already polls.
- **Settings for admins only:** the Settings tab and page are closed to members, and the server no longer sends them a project's public key, origins, members or retention.

Not in this change: the usage limits themselves, pausing one project or one request, stopping a running step, other models or effort levels, pause on the preview's report bar, `nooted-runner init`, and agents connected without the runner.

## Capabilities

### New Capabilities

- `agent-pause`: pausing and resuming agent work.

### Modified Capabilities

- `projects`: model settings per project; settings are for admins only.
- `mcp-server`: the change feed carries the pause state and the project's models.
- `runner-agent-session`: the model follows the phase and the project, delegation in implementation, no Haiku.
- `request-page`: the pause button and state in the sidebar. This capability is introduced by `quiet-ui`, so archive `quiet-ui` before this change.

## Impact

- Depends on `usage-limits`, which introduces holding agent work with a reason and the "Agent" part of Project settings. Build and archive it first.
- `apps/server`: a migration (the next free number), `/api/agent`, project routes, `list_changes`.
- `apps/runner`: Nooted client, orchestrator, agent driver (arguments and environment), system prompt, fake Nooted.
- `apps/web`: pause button, two model fields, Settings tab, settings route, project list.
- Server and runner must be updated together: an older runner ignores the pause.
