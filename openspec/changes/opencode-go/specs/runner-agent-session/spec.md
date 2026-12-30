# Spec Delta

## ADDED Requirements

### Requirement: Sessions on OpenCode Go
A turn of a request on Go SHALL run Claude Code against OpenCode Go with the project's Go model for the phase, under the same tool limits. No Claude credential SHALL be in its environment, its settings folder SHALL be the runner's own, and every model alias, subagents included, SHALL mean the Go model.

#### Scenario: Claude sign-in
- **WHEN** the runner's environment holds a Claude token and a turn runs on Go
- **THEN** the token is not in the turn's environment

### Requirement: One provider per session
A session SHALL only be resumed with the provider it was started with. Otherwise a new session SHALL be started.

#### Scenario: Provider changed
- **WHEN** a request was discussed on Claude and its project is now on Go
- **THEN** the next turn starts a new session

### Requirement: Cost on Go
The cost of a Go turn SHALL be counted from its tokens and Go's listed prices and count toward the request's cost limit.

#### Scenario: Limit reached
- **WHEN** the counted cost reaches the request's limit
- **THEN** the request needs attention
