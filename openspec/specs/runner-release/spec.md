# runner-release Specification

## Purpose
Defines the gates and protections around merging and pushing a change, so releasing happens only for exactly what a person reviewed and approved, and only through the runner.

## Requirements

### Requirement: Release gates
Before releasing, the runner SHALL re-read the request from Nooted and proceed only if all hold: the status is Approved; no agent turn is running for it; the branch's tip equals the reviewed commit; the worktree has no uncommitted changes. If any fails it SHALL not merge, SHALL comment the reason, and SHALL set the request back to In progress.

#### Scenario: All gates pass
- **WHEN** an approved request's branch tip equals its reviewed commit and the worktree is clean
- **THEN** the release continues

#### Scenario: Changed after review
- **WHEN** the branch has a commit that was never reviewed
- **THEN** nothing is merged, the thread says why, and the request is In progress

#### Scenario: Not approved
- **WHEN** the status at that moment is anything but Approved
- **THEN** nothing is merged

### Requirement: Protected files
The runner SHALL refuse to release a branch whose changes touch protected paths: `.nooted/`, `NOOTED.md`, worktrunk config (`.config/wt.toml`), `.claude/`, `.github/workflows/`, `.git*` files, and any additional paths the project config lists. It SHALL tell the person which files, and the change SHALL go through normal review outside the runner.

#### Scenario: Workflow edited
- **WHEN** an approved branch modifies `.github/workflows/ci.yml`
- **THEN** it is not released and the thread names the file

### Requirement: Tests before release
When the manifest has a `test` command the runner SHALL run it in the worktree with the isolation environment before merging, and SHALL not merge when it fails, commenting the tail of its output.

#### Scenario: Tests fail
- **WHEN** the manifest test command exits non-zero
- **THEN** nothing is merged and the thread shows the failure

### Requirement: Merge and push by the runner
The runner SHALL merge with worktrunk's squash-and-rebase merge with hooks disabled, and then push the default branch to its remote itself, using the user's normal credentials, which only the runner has. It SHALL NOT force-push. A rebase conflict or a rejected push SHALL leave the request in needs-attention with the reason commented and SHALL NOT retry a rejected push more than once.

#### Scenario: Successful release
- **WHEN** all gates pass
- **THEN** the change lands on the default branch, the branch is pushed, and the thread shows the resulting commit id

#### Scenario: Default branch moved with conflict
- **WHEN** the default branch gained conflicting commits since the worktree was created
- **THEN** nothing is pushed and the thread explains the conflict

#### Scenario: Rejected push
- **WHEN** the remote rejects the push
- **THEN** the runner does not force it and the request needs attention

### Requirement: Finish
After a successful push the runner SHALL mark the request Done, comment the outcome, and tear the request down.

#### Scenario: Done
- **WHEN** the push succeeds
- **THEN** the request shows Done in Nooted and its worktree, processes and tunnel are gone

### Requirement: Dry run
With `--dry-run` the runner SHALL perform every step including the gates and tests but SHALL NOT merge or push, and SHALL comment what it would have released.

#### Scenario: Dry run release
- **WHEN** an approved request is processed in dry-run mode
- **THEN** the thread says what would be merged and the default branch is unchanged
