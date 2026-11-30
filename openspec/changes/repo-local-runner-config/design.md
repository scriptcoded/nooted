# Design

## Context

See proposal.md for motivation. What exists today in `apps/runner` (observed):
- `config.ts` has one required `url` and a `projects[]` list (id, repo, model, costLimitUsd, protectedPaths, remote); `loadConfig` validates repo paths.
- `runtime.ts` builds one file auth provider (`auth.json`) and one `NootedClient`; the orchestrator takes a single `nooted` client in its deps and looks projects up by Nooted project id. Tracked requests and per-project watermarks in `state.ts` are keyed by item id and project id only.
- `tools.ts` builds a tool server around one client, and the screenshot service uploads through one `upload` function. The release gates read the status through one client.
- Manifest and `NOOTED.md` are read from the main checkout's working tree; `.nooted/` is a protected path for release.
- `git.ts` and `worktree.ts` already resolve the default branch and know the remote.

## Goals / Non-Goals

**Goals:**
- A repo can carry its own settings, including which Nooted instance it uses.
- Several Nooted instances at once, each with its own login, without one's trouble affecting another.
- A repo cannot grant itself privileges: not a server of its choosing, not a higher spend, not fewer protected paths.

**Non-Goals:**
- Prompting to trust new origins, syncing settings from Nooted, per-repo concurrency limits.

## Decisions

**Trust anchor is the global `origins` list, not the repo.** A Nooted server decides when a request is Approved, and Approved triggers a merge and push to the repo's default branch. If the repo named any server, whoever can commit `.nooted/runner.yml` could nominate a server that approves their own change. So the repo's `url` must exactly match (scheme, host, port) an entry in the user's global `origins`; `login` never edits that list, so signing in to something does not authorize any repo to drive releases from it. Old-style config: its `url` is an implicit entry. Alternative: trust on first use with a prompt. Rejected for now: the runner is unattended and a prompt-once rule decays into always-yes.

**Read the committed file from the default branch.** The settings carry privilege, so they come from reviewed history: `git show <remote>/<default>:.nooted/runner.yml`, falling back to the local default branch if the remote ref is missing. Uncommitted edits in the checkout and worktree copies are ignored; that is the same reason the manifest comes from the main checkout, but stricter, because the manifest only affects what runs while the human can see it, whereas these settings raise limits. The manifest keeps reading the working tree so `init` output works before it is committed. Re-read at request start (cheap `git show`), so a released change to the file applies to the next request.

**Tighten-only merge.** Resolution is a pure function `resolveProject(globalEntry?, repoSettings?, globals)`: repo values override the global entry's keys; `protectedPaths` = built-ins plus extras from either source; `costLimitUsd` = min(value, `maxCostLimitUsd`), defaulting to the existing default limit; `remote` must be an existing remote (checked with git); `url` must be trusted. Failures are per project: the project is skipped with a precise message and the others run.

**Per-origin auth: one file and one client per origin.** Token files live at `<configDir>/auth/<sanitized-origin>.json` (mode 0600, atomic writes); the name is a stable, collision-resistant slug of scheme+host+port (host, port, scheme and a short hash), and the origin is also recorded inside the file. A legacy `auth.json` is adopted for the old-style config's `url` on first run (moved, not copied). A small `ClientRegistry` creates `{provider, client}` lazily per origin and tracks per-origin status (`ok` | `needs_login`). `login [origin-or-project]` resolves a trusted origin (the only one if one; asks if several; accepts a project id/name to find its origin) and runs the existing login for it, printing a reminder when the origin is not trusted.

**Failure isolation.** `NeedsLoginError` from an origin marks that origin `needs_login` in the registry. The orchestrator's tick skips that origin's projects (no polling, no turns) and leaves tracked requests untouched; `status` shows it. Successful refresh or `login` clears it on the next tick. It no longer rethrows out of `run`; the runner exits only when it has no usable origin at all and says so.

**Identity includes the origin.** `TrackedRequest` gains `origin`; the state map key becomes `<origin>|<itemId>` and per-project watermarks are keyed `<origin>|<projectId>`. State version 2 migrates version 1 by stamping existing requests and watermarks with the old config's `url` (refusing to migrate, with a clear message, if the config no longer has exactly that one origin). Tool sessions, sessions ids, worktree branch naming (`nooted/<short-id>`, already uniquified), logs (`<logDir>/<origin-slug>/<itemId>`) all use the composite identity.

**Wiring per request.** The orchestrator resolves, per request, `{ origin, client, settings }` through one `ProjectRegistry` (resolved projects + `settingsFor(request)` + `clientFor(origin)`), replacing direct reads of `config.projects` and the single `nooted` dep. `registerSession` takes the session's own client so `read_request`, `comment` and screenshot uploads use the request's origin. Release's `readStatus` and protected-path computation use that request's resolved settings. The log redactor reads the tokens of every origin's file.

**`init` and settings file.** `init` proposes `.nooted/runner.yml` alongside the other two files (allowed paths extended); it writes `project` and `url` only as suggestions for the human, and the output reminds that the `url` must be in `origins`.

## Risks / Trade-offs

- [A trusted origin's operators can drive releases for any repo that points at them] → That is the existing trust relationship (you run or trust that Nooted); the allowlist makes it explicit and per origin.
- [Settings only take effect once committed to the default branch, which surprises people] → The startup/skip message and README say so; `init` reminds to commit.
- [State migration] → One-time, version-guarded, and refuses rather than guesses when the old origin is ambiguous.
- [Legacy token file moved] → Move is atomic and only when the old config's `url` is trusted; otherwise it is left untouched and reported.
- [More moving parts per tick] → Settings are cached per default-branch commit and re-read at request start only; polling cost per origin is unchanged.

## Migration Plan

Deploy by updating the runner; old config and `auth.json` keep working. To adopt repo-local settings: add `.nooted/runner.yml` to the repo and merge it, list the repo under `repos` and its origin under `origins`, then drop the old `projects` entry. No server change; rollback is the previous runner version (it ignores the new files; a migrated state file is version 2 and the old runner refuses it with its version-mismatch error, so keep a copy of `state.json` before upgrading).
