# Proposal

## Why

The runner reads everything from one global config on the workstation, including a single Nooted URL and a single login. In practice each project uses its own Nooted instance, and per-project settings (which Nooted project, model, cost limit, protected paths) belong with the code where they can be committed and reviewed, not in a private file that drifts from the repo. Doing this naively would let a repo choose which server can mark a request Approved, which triggers a merge and push, so it has to be designed with trust in mind.

## What Changes

- A project's settings live in `.nooted/runner.yml` in its repo: the Nooted `url` and `project` id, `model`, `costLimitUsd`, extra `protectedPaths`, `remote`.
- The global config shrinks to what is genuinely global: the repos to watch (`repos`), a list of **trusted Nooted origins** (`origins`), limits and timeouts, directories, and a new ceiling `maxCostLimitUsd`.
- A repo's `url` must match a trusted origin; otherwise that project does not start. A successful login never adds an origin to the trusted list.
- Repo settings are read **only from the committed default branch of the main checkout**, never a worktree and never uncommitted edits, and cannot loosen what the runner's owner set: protected paths can only be added to, and any cost limit is capped by a global ceiling.
- Sign-in becomes **per origin**: one token file per origin, one client per origin, and a login problem on one origin stops only that origin's projects. The old single `auth.json` is migrated.
- Tracked requests record their origin, so item ids from different Nooted instances cannot collide.
- `nooted-runner init` also proposes `.nooted/runner.yml`.
- Old-style configs (a single `url` plus a `projects[]` list) keep working.

## Capabilities

### New Capabilities
- `runner-repo-config`: the repo-local settings file, how and when it is read, the trusted-origin rule and the tighten-only rule.

### Modified Capabilities
- `runner-setup`: global configuration shape, per-origin login and token storage, per-origin failure isolation, `status` and state keyed by origin.
- `runner-release`: protected paths combine the built-in list with additions from repo or config, and can never be reduced.

## Impact

- **Code** (`apps/runner`): `config.ts` (new global shape, compat), new `repo-config.ts`, `auth.ts` and `runtime.ts` (per-origin token files, client registry, migration), `orchestrator.ts` (client and settings resolved per request, per-origin login failure), `state.ts` (origin on requests and watermarks), `tools.ts` and `release.ts` (per-request client and protected paths), `init.ts`, `cli.ts` (`login [origin]`, `status`).
- **Docs**: README "Agent runner" (config shape, example files, trust rules, migration).
- **No server change.** The Nooted server is untouched.
- **Migration**: existing configs and the old `auth.json` continue to work and are migrated on first run.
- **Out of scope**: trust-on-first-use prompts for new origins, syncing settings from Nooted, per-repo `maxActive`.
