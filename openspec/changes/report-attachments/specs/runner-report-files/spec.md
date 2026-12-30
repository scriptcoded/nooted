## Purpose

Opens a report's files on the request's preview with a command the app's repo provides.

## ADDED Requirements

### Requirement: Open command in the manifest
`.nooted/preview.yml` MAY map item ids to `open` (a shell command) and `timeoutSeconds` (default 60, at most 300) under `attachments`. It is read from the main checkout like the rest of the manifest. The command runs in the request's worktree, so it uses the scripts of the change under review. A file whose item has no command SHALL be left without a link.

#### Scenario: Configured
- **WHEN** the manifest names a command for `replay` and a request has a `replay` file
- **THEN** the runner runs it for that file

#### Scenario: Not configured
- **WHEN** a request has a file whose item isn't in the manifest
- **THEN** nothing runs and the file can still be downloaded

#### Scenario: Agent edits the manifest
- **WHEN** an agent changes the command in its worktree's manifest
- **THEN** the main checkout's command still runs

### Requirement: Command input
The command SHALL get `NOOTED_FILE` (absolute path to a copy of the file, outside the worktree), `NOOTED_FILE_ITEM` (the item id), the preview's isolation environment and the manifest's `env`. Nothing from the report SHALL be put into the command text, and the label SHALL NOT be passed. The environment SHALL be the agent's scrubbed one, also without the agent's own model and cloud credentials.

#### Scenario: Secrets
- **WHEN** the runner's environment holds `GH_TOKEN` and `ANTHROPIC_API_KEY`
- **THEN** the command sees neither

#### Scenario: File name
- **WHEN** a report's label contains shell syntax
- **THEN** it is not run and appears in no path or variable

### Requirement: Command output
The command succeeds when it exits 0 within its timeout and the last non-empty line of its standard output is a valid link path (see `report-files`). The runner SHALL send Nooted only that path or `failed`, `timed_out` or `no_path`, never other output, and SHALL kill the command's process group on timeout. Standard error and output go to the request's preview log.

#### Scenario: Path printed
- **WHEN** the command prints progress and then `/replay.html#abc@12.50`
- **THEN** that path is the file's link

#### Scenario: Full address
- **WHEN** the last line is `http://localhost:4801/replay.html#abc`
- **THEN** the result is `no_path`

#### Scenario: Hangs
- **WHEN** the command runs past its timeout
- **THEN** it and its child processes are killed and the result is `timed_out`

### Requirement: When files are opened
When a preview's dev server becomes ready, the runner SHALL clear the request's file links and open its newest 10 files that have a command, and later ones as they arrive while it runs. It SHALL run one command per request at a time, stop it with the preview, and never let a failure affect the preview, the agent's turn or the request's phase.

#### Scenario: Restarted preview
- **WHEN** a preview is started again
- **THEN** the old links are cleared and the command runs again for each file

#### Scenario: Report during review
- **WHEN** a follow-up report with a file arrives while the preview runs
- **THEN** the file is opened without restarting the preview

#### Scenario: Command fails
- **WHEN** the command exits 1
- **THEN** the file's link says `failed` and the request goes on as before
