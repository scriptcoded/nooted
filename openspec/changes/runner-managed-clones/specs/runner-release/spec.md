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
