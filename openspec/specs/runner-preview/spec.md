# runner-preview Specification

## Purpose
Describes how the runner learns to run a target app, and how it gives each change request its own worktree, dev server and public preview URL, so a person can try a change on a real page before approving it.

## Requirements

### Requirement: Preview manifest
The target repo MAY contain `.nooted/preview.yml` describing: `install` (once per worktree), `setup` and `teardown` (per worktree), `start` (the dev server), `ready` (a path and timeout), `test` (optional, run before release), `env`, and `requires` (named shell checks for services that must already be running). The runner SHALL read it from the configured repo's main checkout, never from a request's worktree, and SHALL reject an invalid manifest with a message naming the field.

#### Scenario: Valid manifest
- **WHEN** the main checkout has a manifest with install, start and ready
- **THEN** the runner accepts it and uses it for every request in that repo

#### Scenario: Agent edits the manifest
- **WHEN** a request's agent changes `.nooted/preview.yml` in its worktree
- **THEN** the runner keeps using the main checkout's version

#### Scenario: Invalid field
- **WHEN** the manifest has a `ready` timeout that is not a number
- **THEN** the runner refuses to start requests for that repo and names the field

### Requirement: Isolation environment
Every manifest command SHALL run in the request's worktree with `NOOTED_SLOT` (a small integer unique among live requests), `NOOTED_PORT` (the slot's port from the configured range), `NOOTED_ITEM` (the request id) and the manifest's `env`, so the app can derive per-worktree ports and database names. Slots SHALL be released only after teardown has run.

#### Scenario: Two previews
- **WHEN** two requests run at once
- **THEN** their commands see different `NOOTED_SLOT` and `NOOTED_PORT` values

#### Scenario: Required service missing
- **WHEN** a `requires` check fails before a preview starts
- **THEN** the runner comments which service check failed and the request needs attention

### Requirement: Guidance file
The runner SHALL read `NOOTED.md` from the main checkout and always supply its full text to the agent (see `runner-agent-session`). It SHALL work without the file.

#### Scenario: File present
- **WHEN** `NOOTED.md` says the app needs a database per worktree
- **THEN** every agent session for that repo receives that text

### Requirement: Onboarding
`nooted-runner init <project>` SHALL run an agent in the repo's main checkout that explores the repo and writes proposed `.nooted/preview.yml` and `NOOTED.md` as uncommitted files, never committing, pushing or modifying other files. The runner SHALL then validate the manifest by starting a preview in a temporary worktree and waiting for readiness, and report the result.

#### Scenario: Init succeeds
- **WHEN** the user runs `init` on a Vite app
- **THEN** both files exist uncommitted, the check boots a preview and reports it ready, and the user is told to review and commit them

#### Scenario: Init check fails
- **WHEN** the proposed manifest does not become ready
- **THEN** the runner reports the failure and the log location and leaves the files for the user to fix

### Requirement: Worktrees
Each tracked request SHALL have a worktree on branch `nooted/<short-id>`, created from an up-to-date default branch with worktrunk hooks disabled. The runner SHALL refuse to create it, and comment why, when the local default branch differs from the remote's after a fetch.

#### Scenario: Create
- **WHEN** a request starts triage
- **THEN** a worktree exists on `nooted/<short-id>` based on the current default branch

#### Scenario: Stale local branch
- **WHEN** the local default branch is behind or ahead of the remote
- **THEN** no worktree is created and the thread says the repo needs updating

### Requirement: Dev server and readiness
The runner SHALL run `install`, `setup` and `start` in order, run `start` as a process group it can kill entirely, and wait for the `ready` path to answer on the slot's port within the timeout. A failed or timed-out step SHALL stop the preview, keep its output in the request's log and put the request in needs-attention.

#### Scenario: Ready
- **WHEN** the dev server answers on the ready path
- **THEN** the runner continues to open the tunnel

#### Scenario: Never ready
- **WHEN** the server does not answer within the timeout
- **THEN** the processes are killed and the thread says the preview did not start

### Requirement: Quick tunnel and preview URL
After readiness the runner SHALL start `cloudflared tunnel --url` for the slot's port, read the public `https://*.trycloudflare.com` URL from its output and set it as the request's preview URL at once with status `connecting`, since a quick tunnel only answers some seconds after it prints its address. It SHALL then poll the address and set status `ready` when it answers, or `unreachable` if it has not answered after 90 seconds. If the tunnel exits it SHALL be restarted and the new address published the same way; a status for an old address SHALL never be set on a newer one.

#### Scenario: Preview link
- **WHEN** the tunnel is up
- **THEN** the request page in Nooted shows the public link

#### Scenario: Not connected yet
- **WHEN** the tunnel has printed its address but Cloudflare still answers that the tunnel is not connected
- **THEN** the request page shows the link with "Connecting…", and "Ready" once the address answers

#### Scenario: Never answers
- **WHEN** the address has not answered after 90 seconds
- **THEN** the link stays and is marked "Not responding"

#### Scenario: Tunnel dies
- **WHEN** the cloudflared process exits during review
- **THEN** it is restarted and the preview URL is updated to the new address
