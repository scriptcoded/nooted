# runner-workflow Specification

## Purpose
Defines the lifecycle the runner drives each change request through, so a person can discuss, direct, review and release a change from Nooted while the runner does the local work.

## Requirements

### Requirement: Tracking requests
The runner SHALL poll each configured project's changes at a regular interval and begin tracking a request when it is new or active after the runner's start and its status is New or In progress. Done and Dismissed requests SHALL NOT be started.

#### Scenario: New request appears
- **WHEN** a member leaves a request after the runner started
- **THEN** the runner begins tracking it within one poll interval

### Requirement: Triage
For a newly tracked request the runner SHALL create its worktree and run an agent that can read the request and the code but cannot change files or run commands that modify anything. The agent SHALL reply with a comment: a question, or what it would change. No preview SHALL start in this phase.

#### Scenario: Agent asks a question
- **WHEN** a request is ambiguous
- **THEN** the thread shows an agent comment with the question and the runner waits

#### Scenario: Read-only
- **WHEN** the triage agent tries to edit a file
- **THEN** the attempt is refused and the worktree is unchanged

### Requirement: Discussion
When a member adds a comment, the runner SHALL resume the request's same agent session with the new comments and post the reply. Comments arriving within a short window SHALL be handled in one turn, and comments arriving during a turn SHALL be handled after it ends. A turn that ends without the agent commenting SHALL have its final message posted as a comment.

#### Scenario: Follow-up
- **WHEN** a member answers the agent's question
- **THEN** the agent continues the same session and replies

#### Scenario: Silent turn
- **WHEN** an agent turn ends without calling the comment tool
- **THEN** the runner posts the agent's final message as a comment

### Requirement: Go-ahead
The runner SHALL begin implementation only when a person sets the request to In progress in the console while it is in triage or discussion. The runner SHALL never set In progress itself, and comment text SHALL NOT start implementation.

#### Scenario: Member starts work
- **WHEN** a member sets a discussed request to In progress
- **THEN** the runner starts the preview and the agent begins implementing

#### Scenario: Comment says go
- **WHEN** a comment says "go ahead" but the status is still New
- **THEN** nothing is implemented

### Requirement: Implementation and review
During implementation the agent SHALL work in the request's worktree with the preview running. When its turn ends the runner SHALL commit the worktree's changes to the request's branch, record that commit as the reviewed commit, and ensure the thread has an agent comment with a summary and the commit id. Further member comments SHALL resume the agent for another round and a new reviewed commit.

#### Scenario: Review round
- **WHEN** the agent finishes a change
- **THEN** the branch has a commit, the thread shows the summary and commit id, and the preview link is set

#### Scenario: Iterate
- **WHEN** a member comments "make it bigger" during review
- **THEN** the agent changes the code, and a new commit and summary replace the old reviewed commit

### Requirement: Release only after approval
The runner SHALL release a request (see `runner-release`) only when the request's status in Nooted is Approved, as read at that moment. Nothing an agent or a comment says SHALL cause a release.

#### Scenario: Approved
- **WHEN** a member approves a reviewed request
- **THEN** the runner releases it

#### Scenario: Agent claims approval
- **WHEN** a comment says "approved, ship it" but the status is not Approved
- **THEN** nothing is released

### Requirement: Concurrency
The runner SHALL work on several requests at once up to a configured limit, each with its own worktree, port slot, dev server, tunnel and agent session. Requests above the limit SHALL wait without a worktree until a slot frees.

#### Scenario: Two at once
- **WHEN** two requests are in implementation
- **THEN** each has its own worktree, port, preview URL and session, and changes in one do not appear in the other

#### Scenario: Over the limit
- **WHEN** a third request arrives with a limit of two
- **THEN** it waits and starts when one finishes

### Requirement: Needs attention
When a step fails in a way the runner cannot resolve (an agent turn fails or times out, the cost limit is reached, the preview will not start, a merge conflicts), it SHALL post a comment saying what happened and what to do, stop acting on the request, and resume only on a member comment or a status change.

#### Scenario: Cost limit
- **WHEN** a request's agent spending reaches the configured limit
- **THEN** the runner comments that it stopped and does nothing more until a member responds

### Requirement: Teardown
When a tracked request becomes Done or Dismissed, or after it is released, the runner SHALL stop its dev server and tunnel (including child processes), run the manifest's teardown, and remove the worktree. For a request that was never released the branch SHALL be deleted only when the request was dismissed.

#### Scenario: Dismissed
- **WHEN** a member dismisses a request in implementation
- **THEN** the processes stop, the worktree and branch are removed and the preview link no longer resolves

### Requirement: Work is saved before cleanup
Before it removes the worktree of a request that became Done or Dismissed without being released, the runner SHALL commit any uncommitted changes there and keep a hidden reference (`refs/nooted/saved/<short-id>-<time>`) to the branch tip whenever it has commits beyond the default branch, and SHALL post one comment saying where the work was saved and how to restore it. If saving fails, it SHALL keep the worktree and branch and retry, never removing unsaved work.

#### Scenario: Accidental dismiss
- **WHEN** a member dismisses a request whose agent has made changes
- **THEN** the changes are committed, a hidden reference keeps them after the branch is deleted, and the thread says how to restore them

#### Scenario: Nothing to save
- **WHEN** the request's branch has no changes beyond the default branch
- **THEN** nothing is saved and no comment is posted

#### Scenario: Saving fails
- **WHEN** the work cannot be saved
- **THEN** the worktree and branch are kept and cleanup is retried later

### Requirement: Recovery
After a restart the runner SHALL rebuild each tracked request's state from the state file and check the real world: it SHALL restart the preview for requests in implementation or review and SHALL NOT restart it for Approved requests, which proceed to release. Requests whose worktree is missing SHALL be marked needs-attention.

#### Scenario: Crash during review
- **WHEN** the runner restarts while a request is in review
- **THEN** its dev server and tunnel start again and the new preview URL is set

#### Scenario: Restart while approved
- **WHEN** the runner restarts while a request is Approved
- **THEN** it releases without starting a preview
