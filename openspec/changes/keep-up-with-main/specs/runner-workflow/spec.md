# Spec Delta

## ADDED Requirements

### Requirement: Main is brought in before each round
Before each implementation turn the runner SHALL fetch and merge the project's default branch into the request's branch, first committing uncommitted work there. It SHALL merge, not rebase, with git hooks and rerere off. Its closing comment SHALL say how many commits came in. When the default branch cannot be updated, the round SHALL go on without it and the comment SHALL say why.

#### Scenario: Teammate released first
- **WHEN** a member asks for a change after someone else's request was released
- **THEN** the agent works on a branch that contains that release, and the comment says commits were brought in

#### Scenario: Nothing new
- **WHEN** the default branch has not moved
- **THEN** no commit is made, nothing is reinstalled and the comment does not mention it

#### Scenario: Left over from a failed turn
- **WHEN** the worktree has uncommitted changes and the default branch has moved
- **THEN** the changes are committed to the request's branch before the merge, and nothing is lost

#### Scenario: Offline
- **WHEN** the fetch fails
- **THEN** the round runs on the branch as it is and the comment says that `main` was not brought in

### Requirement: The agent resolves conflicts in a round
When the merge conflicts, the runner SHALL leave it open and tell the agent which files conflict. After the turn it SHALL commit the merge only if none of them holds conflict markers; otherwise it SHALL keep the merge and need attention. The result SHALL be reviewed like any round. A conflict in a protected file SHALL abort the merge and need attention instead.

#### Scenario: Conflict in a round
- **WHEN** `main` and the request changed the same lines
- **THEN** the agent resolves them, the runner commits the merge, and the comment names the files and asks the person to check them

#### Scenario: Left unresolved
- **WHEN** a conflicted file still has markers after the turn
- **THEN** nothing is committed, the thread names the file, and the next comment continues the same merge

#### Scenario: Protected file
- **WHEN** the conflict is in `.github/workflows/ci.yml`
- **THEN** the agent does not get it, the worktree is as before the merge, and the thread says to merge this change outside the runner

### Requirement: A conflict at release starts a round
When bringing in the default branch conflicts during a release, the runner SHALL change nothing in the worktree, SHALL comment that the approval no longer holds, which files conflict and that the agent is resolving them, SHALL set the request to In progress and SHALL start that round without waiting. It SHALL NOT release until a person approves again.

#### Scenario: Conflict after approval
- **WHEN** an approved request conflicts with `main`
- **THEN** the thread says so, the request is In progress, the agent resolves the conflict, and the request waits for review

#### Scenario: Approve again
- **WHEN** the person approves the resolved result and `main` has not conflicted again
- **THEN** it is released

### Requirement: Dependencies and preview follow main
When a merge brought commits in, the runner SHALL run the manifest's `install` and `setup` again before the next test or preview, with the dev server stopped, then start it again. It SHALL keep the tunnel, so the preview URL stays the same. A failing step SHALL be handled like a failed preview in a round, and like a failed test in a release. In a conflicted merge this SHALL happen after the merge is committed.

#### Scenario: New dependency on main
- **WHEN** `main` added a package and a round starts
- **THEN** it is installed before the agent's turn, and the preview answers on the same URL

#### Scenario: Install fails at release
- **WHEN** `install` fails after `main` was brought into an approved request
- **THEN** nothing is merged, the thread shows the output and the request is In progress

### Requirement: A stop halfway is continued
After a restart the runner SHALL continue from what git and its state file show: it SHALL finish an open merge in a round, SHALL run a pending `install` and `setup`, and SHALL put a branch that was squashed but not pushed back to where it was, unless it is finishing that push. It SHALL NOT discard uncommitted work to do so.

#### Scenario: Killed during install
- **WHEN** the runner is killed while installing after a merge
- **THEN** the next start installs again before tests or preview

#### Scenario: Killed with a conflict open
- **WHEN** the runner is killed while the agent resolves a conflict
- **THEN** the next round continues the same merge and does not start another

#### Scenario: Killed after the tests of a release
- **WHEN** the runner is killed after merging `main` into an approved branch
- **THEN** the next start accepts the branch, tests it and releases it

#### Scenario: Killed after the squash
- **WHEN** the runner is killed after the squash and before the default branch moved
- **THEN** the branch is restored and the release starts again
