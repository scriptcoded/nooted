# Spec Delta

## MODIFIED Requirements

### Requirement: Release gates
Before releasing, the runner SHALL re-read the request and proceed only if the status is Approved, no agent turn is running, the worktree has no uncommitted changes, and the branch's tip is the reviewed commit, or that commit with only clean merges of the default branch on it. If any fails it SHALL not merge, SHALL comment the reason, and SHALL set the request back to In progress.

#### Scenario: All gates pass
- **WHEN** an approved request's branch tip equals its reviewed commit and the worktree is clean
- **THEN** the release continues

#### Scenario: Changed after review
- **WHEN** the branch has a commit that was never reviewed
- **THEN** nothing is merged, the thread says why, and the request is In progress

#### Scenario: Not approved
- **WHEN** the status at that moment is anything but Approved
- **THEN** nothing is merged

#### Scenario: Only main was added
- **WHEN** the branch has the reviewed commit and a merge of the default branch that git made without conflict
- **THEN** the release continues and the request stays approved

#### Scenario: A merge with something added by hand
- **WHEN** a merge commit after the reviewed commit differs from what git's automatic merge of its parents gives
- **THEN** nothing is merged and the request is In progress

### Requirement: Tests before release
The runner SHALL bring the default branch into the request's branch before testing. When the manifest has a `test` command it SHALL run it in the worktree, on that result, with the isolation environment, and SHALL not merge when it fails, commenting the tail of its output and how many commits it brought in.

#### Scenario: Tests fail
- **WHEN** the manifest test command exits non-zero
- **THEN** nothing is merged and the thread shows the failure

#### Scenario: Only the combination fails
- **WHEN** the reviewed commit passes the tests alone but fails them with the newer default branch merged in
- **THEN** nothing is merged, the thread shows the failure and that commits from the default branch were included, and the request is In progress

#### Scenario: No test command
- **WHEN** the manifest has no `test` command and the default branch merges cleanly
- **THEN** the release continues, and the comment says that the combination was not tested

### Requirement: Merge and push by the runner
The runner SHALL merge with worktrunk's squash-and-rebase merge, hooks disabled and worktree kept, then push the default branch itself with the user's credentials, which only the runner has. It SHALL NOT force-push. It SHALL merge only onto the default branch commit that was brought in and tested. A rejected push SHALL leave the request in needs-attention with the reason commented and the branch as it was before the merge, and SHALL NOT be retried more than once.

#### Scenario: Successful release
- **WHEN** all gates pass
- **THEN** the change lands on the default branch, the branch is pushed, and the thread shows the resulting commit id

#### Scenario: Default branch moved with conflict
- **WHEN** the default branch gained conflicting commits since the worktree was created
- **THEN** nothing is pushed, the approval is withdrawn, and a round to resolve the conflict starts

#### Scenario: Rejected push
- **WHEN** the remote rejects the push
- **THEN** the runner does not force it, the request needs attention, and its worktree and reviewed commit are still there

## ADDED Requirements

### Requirement: Main moving during a release
Right before merging, the runner SHALL fetch again. When the default branch has moved since it was brought in, the runner SHALL bring it in and test again, at most three times in one release, and then stop as needs-attention. Releases of one repository SHALL run one at a time. Before merging it SHALL check again that the worktree is clean and the branch tip is the tested commit.

#### Scenario: Pushed during the tests
- **WHEN** a teammate pushes while the tests run
- **THEN** the runner brings the push in and tests again before merging

#### Scenario: Never settles
- **WHEN** the default branch has moved after each of three test runs
- **THEN** nothing is merged and the thread asks for a new approval later

#### Scenario: Two approvals in a row
- **WHEN** two requests of one repository are approved within a second
- **THEN** the second is brought up to date and tested only after the first has been released or stopped

#### Scenario: Tests leave files behind
- **WHEN** the test or install command changes a tracked file or leaves an untracked one
- **THEN** nothing is merged and the thread names the files

### Requirement: Changes from main are not the request's
The protected-path check SHALL cover only what the request's branch changes compared with the default branch commit that was brought in. A protected file that changed on the default branch SHALL NOT stop a release.

#### Scenario: Workflow changed on main
- **WHEN** someone else changed `.github/workflows/ci.yml` on the default branch and the request did not touch it
- **THEN** the request is released

#### Scenario: Request changes it as well
- **WHEN** the request's own changes include a protected file
- **THEN** it is not released and the thread names the file
