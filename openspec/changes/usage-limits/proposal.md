# Proposal

## Why

Two people send requests through one runner, and the runner works on one person's Claude plan. Nothing stops agent work from using up the 5-hour or weekly limit that the plan's owner also needs. The only limit today is a cost limit per request.

## What Changes

- Before every agent step the runner reads how much of the plan is used. When a limit is reached, the step waits and starts by itself later. A step already running always finishes.
- **5-hour:** waits while usage is at or above a fixed mark (60% by default) until the reset.
- **Weekly:** the mark follows the week: the share of the week passed plus "Ahead of pace by at most" (15 by default), never above 95%. Work starts when the mark passes the usage, or at the reset if that is sooner.
- If both limits hold, the later time counts. Reset times come from the plan; no weekday is assumed.
- The request page says when and why in plain words, and the sidebar has a "Waiting" group.
- An admin can press "Run anyway" to start one held step. The server refuses everyone else.
- A new admin page, Project settings > Agent, shows usage in percent and holds the two settings.
- The runner's comments about a request's own cost limit no longer contain dollar amounts.

Tests, merging after Approve and starting a preview never wait: they don't use Claude.

Not in this change: pause and choice of models (`pause-and-models`, which reuses the waiting state), a model's own weekly limit, a history of usage, messages about waiting (`discord-notifications`), hiding the existing settings from members (`pause-and-models`), agents that don't run under the runner, `nooted-runner init`, and the rest of the settings pages in the new look.

## Capabilities

### New Capabilities

- `usage-limits`: the two limits, the start time, what happens when usage can't be read, Run anyway and the admin settings.

### Modified Capabilities

- `runner-agent-session`: no money in what the runner writes on a request.
All additions.

- `runner-workflow`: agent steps wait and resume.
- `mcp-server`: a tool for the runner to report usage and fetch the settings, and a held activity state.
- `request-status`: the wording and group of a waiting request.
- `request-page`: the Waiting group, Run anyway and the Agent page.

`request-status` and `request-page` are introduced by `quiet-ui`, and the activity reporting by `agent-activity-indicator`. Archive both before this change.

## Impact

- `packages/shared`: a pure module for the marks and start time; `held` in the activity states and the status module.
- `apps/server`: a migration (next free number), two admin routes, a Run anyway route, one MCP tool.
- `apps/runner`: reading usage, holding and releasing steps, saved across restarts; the agent's output format changes to a stream.
- `apps/web`: waiting state, sidebar group, Agent page.
- `packages/sdk/e2e` and `README.md`.
- Depends on two undocumented outputs of Claude Code (see design). Update the server before the runner. The runner must be signed in as an instance admin.
