# Spec Delta

## ADDED Requirements

### Requirement: A rejected push does not block the runner's own clone
When the remote rejects the push of a change merged in a clone that the runner made, the runner SHALL keep the merged commit under a hidden reference, set the clone's default branch back to the remote's, and name the commit in its comment on the request. It SHALL NOT force the push. In a checkout listed by path it SHALL leave the default branch alone, as before.

#### Scenario: Someone pushed at the same moment
- **WHEN** a teammate's push lands between the merge and the runner's push
- **THEN** the teammate's commit stays, the request needs attention with the saved commit named, and other requests can still start and be released

#### Scenario: Network failure is not a rejection
- **WHEN** the push fails because the network is down
- **THEN** the merged commit stays on the clone's default branch and the push is retried

### Requirement: An interrupted release is finished or set aside
When a runner is killed during a release from its own clone, the next start SHALL finish that release if the request is still approved. Otherwise it SHALL keep an unpushed merge under a named ref and return the clone to the remote's branch, so other requests are not blocked. A commit by someone else SHALL never be taken for the request's merge.

#### Scenario: Killed between merge and push
- **WHEN** the runner starts again and the request is still approved
- **THEN** the merge is pushed and the request is Done, also when its worktree is already removed

#### Scenario: Approval withdrawn meanwhile
- **WHEN** the runner starts again and the request is In progress
- **THEN** nothing is pushed, the merge is kept under a named ref, and new requests for the repo can start

#### Scenario: Killed after the push
- **WHEN** the push had already gone through, and others have pushed since
- **THEN** the request is marked Done with its own commit

#### Scenario: Killed before the merge
- **WHEN** the merge had not been made
- **THEN** the release starts from the beginning
