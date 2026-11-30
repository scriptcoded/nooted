# Spec Delta

## MODIFIED Requirements

### Requirement: Runner configuration
The runner SHALL read a global config file at `~/.config/nooted-runner/config.json` (overridable with `--config`) naming the repos to watch (`repos`, absolute paths), the trusted Nooted origins (`origins`), limits and timeouts, the preview port range, and a ceiling on per-request cost. For compatibility a config with a single `url` and a `projects` list of Nooted project id, repo path and optional settings SHALL still be accepted. Unknown keys and relative repo paths SHALL be rejected at startup with a message naming the problem.

#### Scenario: Valid config
- **WHEN** the config lists one repo that is an existing git repository and its trusted origin
- **THEN** the runner starts and polls that project

#### Scenario: Bad repo path
- **WHEN** a configured repo path is not an existing git repository
- **THEN** the runner refuses to start and names the repo and path

#### Scenario: Old-style config
- **WHEN** the config has a single `url` and a `projects` list as before
- **THEN** it works unchanged, with that `url` as the trusted origin

### Requirement: Login
`nooted-runner login [origin-or-project]` SHALL sign in to one trusted Nooted origin with OAuth (dynamic client registration, authorization code with PKCE, a loopback redirect) requesting exactly `feedback.read feedback.write feedback.collaborate`, and store the tokens for that origin in a file readable only by the user. With no argument it SHALL use the only trusted origin, and with several it SHALL ask which. The runner SHALL refresh access tokens before they expire and SHALL treat a failed refresh as that origin needing login.

#### Scenario: First login
- **WHEN** the user runs `login` for an origin and approves on Nooted's consent page
- **THEN** that origin's tokens are stored with owner-only permissions and later commands use them without prompting

#### Scenario: Several origins
- **WHEN** two origins are trusted and the user runs `login` without an argument
- **THEN** the command lists them and asks which one

#### Scenario: Revoked grant
- **WHEN** the user revokes the runner on one Nooted's Connected agents page
- **THEN** the next poll of that origin fails to refresh and that origin's projects stop with an instruction to run `login` for it

### Requirement: Commands
The runner SHALL offer `run` (poll and handle requests; `--dry-run` does everything except merge and push), `status` (each tracked request with its origin, state, branch, preview URL and last error), `init <project>` (see `runner-preview`), `adopt <item-id>` (start tracking an item that existed before the runner) and `login`.

#### Scenario: Status
- **WHEN** the user runs `status` while two requests from different origins are tracked
- **THEN** both are listed with origin, state, branch and preview URL

### Requirement: Local state and logs
The runner SHALL persist its tracked requests (origin, state, branch, worktree path, session id, port slot, reviewed commit, handled-comment time, spent cost) and per-project polling positions keyed by origin and project, in a state file written atomically, and SHALL write per-request logs of agent turns and processes to a log directory, with the tokens of every origin and the content of environment variables never logged.

#### Scenario: Restart
- **WHEN** the runner is stopped and started again
- **THEN** it resumes tracking from the state file (see `runner-workflow`)

#### Scenario: Secrets in logs
- **WHEN** a request's logs are read after a run with two origins signed in
- **THEN** they contain neither origin's OAuth tokens nor environment variable values

## ADDED Requirements

### Requirement: Per-origin sign-in
Sign-in SHALL be stored and used per origin: one token file per origin and one Nooted connection per origin. A single legacy token file from an earlier version SHALL be adopted for the origin of the old config's `url` on first run.

#### Scenario: Two instances
- **WHEN** two projects use different trusted origins, each with its own login
- **THEN** each project's requests are read and answered through its own origin's connection

#### Scenario: Legacy token file
- **WHEN** an old `auth.json` exists and the old-style config's `url` is trusted
- **THEN** it is used for that origin without logging in again

### Requirement: Origin failures are isolated
A sign-in failure on one origin SHALL stop only that origin's projects, with a log line and a note in `status` saying to run `login` for it, and SHALL NOT stop the runner or other origins' projects. Requests already tracked on that origin SHALL be left untouched until it works again.

#### Scenario: One origin needs login
- **WHEN** origin A's refresh fails while origin B is fine
- **THEN** B's requests continue to be handled and `status` shows A needs login

### Requirement: Request identity includes the origin
A tracked request SHALL be identified by its origin and item id, so two Nooted instances using the same item id never share state, worktrees or sessions.

#### Scenario: Same id on two instances
- **WHEN** two origins each have a request with the same id
- **THEN** they are tracked separately with separate worktrees and sessions
