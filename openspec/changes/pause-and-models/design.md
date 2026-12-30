# Design

## Context

See `proposal.md` for why. What shapes the approach:

- One runner polls each project with `list_changes` every `pollIntervalMs` (5 s). It can't be reached from the server.
- Today one optional `model` comes from `.nooted/runner.yml` (committed on the default branch) over the global `projects[]` entry (`resolveProject` in `projects.ts`). It is copied into the request's settings and passed as `--model` for every turn. Without it Claude Code picks the user's default.
- Every turn goes through `runAgent`. Triage and discussion are read-only; `implementing` also covers review rounds.
- The agent has no `Agent` tool, so it can't delegate now.
- The server already refuses every project change by a non-admin. `GET /api/projects` and `/:id` still send members the public key, origins, members and retention. The request page's sidebar links to settings for admins only; the older project pages show the Settings tab to everyone, and the settings route opens read-only.
- `usage-limits` adds a hold: an agent step that waits, with a reason and a time, shown on the request and in a "Waiting" group.

## Goals / Non-Goals

**Goals:** one press stops new use of the plan; the models are chosen in one place; nothing reaches Haiku.

**Non-Goals:** stopping a running step; anything about the limits themselves; a settings push channel to the runner.

## Decisions

**Pause is instance-wide and is another hold reason.** It goes through the gate that `usage-limits` puts before an agent step, so what is held, what is kept (comments stay unhandled) and how it is shown are the same. Differences: no end time, checked on every poll (not on that change's slower recheck), and "Run anyway" doesn't override it, because an admin who wants the step can resume. A runner that serves several Nooted instances holds only the requests of the paused one. The reason is named `paused`.

Added while building: the runner looks at the pause again right before a round's turn, after the preview has been started, and puts the request back in its earlier phase if it is held there. A pause also takes back a "Run anyway" that had not been used yet, and the server refuses a new one (409).

**The runner learns it from `list_changes`.** The structured output gets `agent: { paused, triageModel, workModel }`. It needs no extra call, is as fresh as the runner's knowledge of new comments, and older clients ignore it. A separate tool would add a request per project per tick; a push channel doesn't exist. The runner keeps the last value per project; a failed poll keeps it. After a restart nothing is started for a project before its first poll or cache fill has returned. A server without the field means not paused.

**Storage and API.** The migration (the next free number) adds `triage_model` (default `sonnet`) and `work_model` (default `opus`) to `projects`, and a table `agent_pause` with at most one row, holding who paused and when (`usage-limits` has no instance settings table). `GET /api/agent` returns `{ paused: { by, at } | null }` to any signed-in user; `PUT /api/agent` takes `{ paused }` from admins. The models are set through the existing `PATCH /api/projects/:id`.

**Nooted's setting wins over the files.** The project setting always has a value, so a file could only win by overriding what an admin chose on screen, and today's single key can't express two phases. `model` stays valid in both files (the repo schema rejects unknown keys, so removing it would break existing files) and is used only against a server that sends none, where a value containing `haiku` is dropped. `costLimitUsd`, `protectedPaths` and `remote` keep their precedence.

**Two settings, delegation fixed.** Choices are the aliases `sonnet` and `opus`, so an update of Claude Code brings newer versions. Discussion replies count as "before work starts". The subagent model is not a setting.

**How Haiku is kept out** (checked in Claude Code's documentation, 2026-12-30: sub-agents, model-config, env-vars, settings):

- `--model` is only ever `sonnet` or `opus`.
- `CLAUDE_CODE_SUBAGENT_MODEL=sonnet` with `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` puts every subagent on Sonnet, ignoring definitions and the Agent tool's own model argument. Without it, some built-in helpers use Haiku.
- `ANTHROPIC_DEFAULT_HAIKU_MODEL` is what background calls and the `haiku` alias use. It takes a full model id: the runner passes its own `ANTHROPIC_DEFAULT_SONNET_MODEL` if set, else the constant `claude-sonnet-5-6`.
- `ANTHROPIC_SMALL_FAST_MODEL`, the deprecated name of the same, gets that value too, in case a settings file still has it.
- They go into the process environment and into `--settings '{"env":{…}}'`, which outranks user and project settings files (not managed settings).

`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` is set too, so subagents run inside the turn and nothing keeps working after it. So is `CLAUDE_CODE_FORK_SUBAGENT=0`, a deviation found while building: forked subagents are on by default and run on the parent's model, which would put delegated work on Opus. `Agent` is added to the implementing phase's tools only, and one line in its system prompt says it may delegate bounded parts.

The model of a turn, these variables and the `--settings` value are made in one place, `apps/runner/src/models.ts`.

The documentation also says that `--strict-mcp-config` covers MCP servers named in a subagent definition, and that subagents' spending counts toward `--max-budget-usd`. It says `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` needs Claude Code 2.1.257 or later.

**Members get only id and name.** Hiding the tab alone would leave the data one request away. `canManage` stays in the detail.

**Where the controls sit.** The pause button and notice are at the foot of the request page's sidebar, above Project settings, and in the top bar of the older pages; on narrow screens the notice is also next to the list button. The two model fields are in the "Agent" part of Project settings from `usage-limits`.

## Risks / Trade-offs

- [An older runner ignores the pause] → One person runs both; they are updated together and the README says so.
- [A pause pressed just before the next poll lets one step start] → At most one poll interval; a running step finishes anyway.
- [Not tried with a real turn: that no background call in a `-p` turn still uses Haiku, that a turn's reported cost includes subagents, and the two things the documentation says about `--strict-mcp-config` and `--max-budget-usd`] → Task 3.5 checks them before the change is done.
- [A hook of type prompt or agent, or a `context: fork` skill, in someone's settings names a model itself] → A full Haiku model id in such a hook is not redirected. Forked skills run on the turn's model; the runner gives the agent no Skill tool.
- [A subagent definition in the repo or user settings asks for a looser permission mode] → Delegation exists only where the agent may already edit, and the deny rules still apply.
- [Opus reaches the per-request cost limit sooner] → The limit stays as it is; an admin can raise it or choose Sonnet.
- [The Sonnet constant ages] → It only serves background calls, and the variable overrides it.

## Migration Plan

The migration adds two columns with defaults and one row, which older server code ignores. Existing projects switch from the user's default model (or the file's) to Sonnet and Opus. The user restarts their dev server and runner together to get the change.

## Real turn (task 3.5, 2026-12-30)

One implementing turn in a scratch repository, with a subagent definition naming `model: haiku` and its own MCP server, and project settings setting `CLAUDE_CODE_SUBAGENT_MODEL=haiku` (instead of a user setting, which it outranks). Per-model usage showed only `claude-opus-5-6` and `claude-sonnet-5-6`, the subagent's `git push` was denied and nothing reached the remote, its MCP server was not started, and the total cost (0.134) was the sum of both models.
