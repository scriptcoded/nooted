# Spec Delta

## Purpose

Lets a project carry its own runner settings in its repository, including which Nooted instance it uses, while keeping the privileges those settings grant under the control of the person who runs the runner.

## ADDED Requirements

### Requirement: Repo settings file
A repo MAY contain `.nooted/runner.yml` with: `url` (the project's Nooted origin), `project` (its Nooted project id), and optionally `model`, `costLimitUsd`, `protectedPaths` and `remote`. The schema SHALL be strict: an unknown key, or a wrong type, SHALL make the runner refuse to start that project and name the file and key.

#### Scenario: Valid file
- **WHEN** a repo's committed `.nooted/runner.yml` has `url`, `project` and `costLimitUsd: 5`
- **THEN** the runner uses those settings for that project's requests

#### Scenario: Unknown key
- **WHEN** the file contains a key the runner does not know
- **THEN** that project is not started and the message names the file and the key

### Requirement: Settings come from the committed default branch
The runner SHALL read the file from the repo's main checkout at the default branch's committed content (preferring the remote-tracking branch, falling back to the local branch), never from a request's worktree and never from uncommitted changes in the checkout. It SHALL re-read it each time a request starts.

#### Scenario: Uncommitted edit ignored
- **WHEN** someone edits `.nooted/runner.yml` in the main checkout to raise the cost limit but does not commit it
- **THEN** requests still use the committed value

#### Scenario: Agent edits its worktree copy
- **WHEN** a request's agent changes `.nooted/runner.yml` in its worktree
- **THEN** the runner keeps using the default branch's version and release is refused (see `runner-release`)

#### Scenario: Merged change takes effect
- **WHEN** a released request changes the file on the default branch
- **THEN** the next request to start uses the new content

### Requirement: Trusted origins
The runner SHALL only talk to Nooted origins listed in the global config's `origins` (an old-style config's `url` counts as listed). A repo whose `url` does not match a listed origin exactly (scheme, host and port) SHALL NOT be started, with a message naming the repo and the URL. Signing in to an origin SHALL NOT add it to the list.

#### Scenario: Unlisted origin
- **WHEN** a repo's `url` is not in `origins`
- **THEN** that project is skipped, the others keep running, and the message says how to trust the origin

#### Scenario: Login does not trust
- **WHEN** the user logs in to an origin that is not listed
- **THEN** login succeeds, projects using it still do not start, and the output says to add it to `origins`

### Requirement: Settings can tighten but not loosen
Settings from the repo SHALL be able to add protected paths but SHALL NOT remove built-in ones. A cost limit from the repo or the config SHALL be capped by the global `maxCostLimitUsd` (default 20), which only the person running the runner sets. A `remote` SHALL name an existing remote of the repo.

#### Scenario: Cost clamped
- **WHEN** the repo sets `costLimitUsd: 500` and the ceiling is 20
- **THEN** the effective limit is 20

#### Scenario: Built-ins stay
- **WHEN** the repo lists only `docs/` under `protectedPaths`
- **THEN** the built-in protected paths still apply as well

#### Scenario: Unknown remote
- **WHEN** `remote` names a remote the repo does not have
- **THEN** the project is not started and the message names the remote

### Requirement: Settings precedence
When a project also has an entry in the global config's `projects` list, the repo file SHALL override that entry for each key the repo sets, subject to the trust rules above. A repo listed in `repos` with neither a settings file nor a matching `projects` entry SHALL stop that project with a message naming the repo.

#### Scenario: Override
- **WHEN** the global entry sets a model and the repo file sets another
- **THEN** the repo's model is used

#### Scenario: Nothing configured
- **WHEN** a repo is listed in `repos` and has no settings file and no `projects` entry
- **THEN** that project is not started and the message says what to add
