# Spec Delta

## ADDED Requirements

### Requirement: Go key
The runner SHALL take the OpenCode Go key only through its own command, keep it in a file readable by its owner only, and give it only to Go sessions. The key SHALL NOT be stored in Nooted or a repository, SHALL NOT be given to preview commands and SHALL NOT appear in the runner's logs. A key that OpenCode refuses SHALL NOT be saved.

#### Scenario: Key entered
- **WHEN** the owner runs `nooted-runner go-key` and enters a key that OpenCode accepts
- **THEN** it is saved with mode 0600 and the next step of a project on Go uses it

#### Scenario: Refused key
- **WHEN** OpenCode answers that the key is not valid
- **THEN** nothing is saved and the command says so

### Requirement: Without a key
A project on OpenCode Go on a runner without a Go key SHALL be worked on with Claude, and the Agent page SHALL say that there is no key and how to enter one. A refused key or a Go limit SHALL NOT move work to Claude.

#### Scenario: No key yet
- **WHEN** a project is on Go and no key has been entered
- **THEN** its steps run on Claude with Claude's models and limits

### Requirement: Continue with Claude
An admin SHALL be able to continue one request of a project on Go with Claude. Its next step SHALL start a new session that reads the thread again. Nothing SHALL switch provider by itself.

#### Scenario: DeepSeek is stuck
- **WHEN** an admin presses Continue with Claude on a request that needs attention
- **THEN** the request's next step runs on Claude in a new session, and other requests stay on Go

#### Scenario: A member
- **WHEN** a member asks for it
- **THEN** the server refuses
