# runner-setup Specification

## Purpose
Defines how the runner is configured, how it signs in to Nooted, which commands it offers and what it keeps on disk, so one person can run it safely on their own workstation.

## Requirements

### Requirement: Runner configuration
The runner SHALL read a config file at `~/.config/nooted-runner/config.json` (overridable with `--config`) naming the Nooted origin and, per project, the Nooted project id, the absolute path of the local repo and optionally a model, a per-request cost limit and the preview port range. Unknown keys and relative repo paths SHALL be rejected at startup with a message naming the problem.

#### Scenario: Valid config
- **WHEN** the config lists one project with an existing git repository path
- **THEN** the runner starts and polls that project

#### Scenario: Bad repo path
- **WHEN** a configured repo path is not an existing git repository
- **THEN** the runner refuses to start and names the project and path

### Requirement: Login
`nooted-runner login` SHALL sign in to Nooted with OAuth (dynamic client registration, authorization code with PKCE, a loopback redirect) requesting exactly `feedback.read feedback.write feedback.collaborate`, and store the tokens in a file readable only by the user. The runner SHALL refresh access tokens before they expire and SHALL stop with a clear instruction to run `login` again if refresh fails.

#### Scenario: First login
- **WHEN** the user runs `login` and approves on Nooted's consent page
- **THEN** tokens are stored with owner-only permissions and later commands use them without prompting

#### Scenario: Revoked grant
- **WHEN** the user revokes the runner on Nooted's Connected agents page
- **THEN** the next poll fails to refresh and the runner stops handling requests and says to run `login`

### Requirement: Commands
The runner SHALL offer `run` (poll and handle requests; `--dry-run` does everything except merge and push), `status` (each tracked request with its state, branch, preview URL and last error), `init <project>` (see `runner-preview`), `adopt <item-id>` (start tracking an item that existed before the runner) and `login`.

#### Scenario: Status
- **WHEN** the user runs `status` while two requests are tracked
- **THEN** both are listed with state, branch and preview URL

### Requirement: Existing backlog is not touched
On its first run for a project the runner SHALL record the current time and handle only requests with activity after it. Older requests SHALL be handled only after `adopt`.

#### Scenario: Old requests
- **WHEN** the runner starts for the first time on a project with 12 open requests
- **THEN** none is touched until the user adopts one

### Requirement: Local state and logs
The runner SHALL persist its tracked requests (state, branch, worktree path, session id, port slot, reviewed commit, handled-comment time, spent cost) in a state file written atomically, and SHALL write per-request logs of agent turns and processes to a log directory, with tokens and the content of environment variables never logged.

#### Scenario: Restart
- **WHEN** the runner is stopped and started again
- **THEN** it resumes tracking from the state file (see `runner-workflow`)

#### Scenario: Secrets in logs
- **WHEN** a request's logs are read after a run
- **THEN** they contain no OAuth token or environment variable values
