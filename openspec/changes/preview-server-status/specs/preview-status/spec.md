# Spec Delta

## Purpose

Describes the state of a request's preview server as people and agents see it, and how a restart is asked for.

## ADDED Requirements

### Requirement: One preview state
A request's preview SHALL be in one of: Not started yet, Starting, Running, Restarting, Crashed or Stopped. A crash SHALL carry a fixed reason: did not start, exited, not answering, or address not reachable. A preview link whose state nobody has reported SHALL be shown as a link only, with no state.

#### Scenario: Never started
- **WHEN** a request has no preview link and nothing was reported
- **THEN** its preview is "Not started yet"

#### Scenario: Link without reports
- **WHEN** an agent sets a preview link without a status
- **THEN** the link is offered and no state is shown

### Requirement: A silent reporter is not running
When a preview's state was reported by a reporter that repeats it, and the latest report is older than 60 seconds, Starting, Running and Restarting SHALL be shown as Stopped with the reason that the runner isn't responding. A state set once together with a link SHALL NOT age.

#### Scenario: Runner killed
- **WHEN** the last report said Running and is 2 minutes old
- **THEN** the preview is Stopped, "the runner isn't responding", and no restart is offered

#### Scenario: Agent without the runner
- **WHEN** an agent set a link as ready an hour ago and never reports a state
- **THEN** the preview is still Running

### Requirement: Asking for a restart
A signed-in admin or project member SHALL be able to ask for a restart when the preview is Running, Crashed or Stopped, its runner reported within 60 seconds, and the request is New or In progress. Otherwise it SHALL be refused with the reason and not kept for later. A second ask before the runner has begun SHALL change nothing.

#### Scenario: Member restarts
- **WHEN** a project member asks to restart a crashed preview
- **THEN** the request is accepted and shown as asked for until the runner begins

#### Scenario: Runner offline
- **WHEN** the runner has not reported for 2 minutes
- **THEN** the restart is refused and nothing happens when the runner returns

#### Scenario: Approved request
- **WHEN** someone asks to restart the preview of an Approved request
- **THEN** it is refused

#### Scenario: Preview token
- **WHEN** a restart is asked for with a preview token or an agent's token
- **THEN** it is refused

### Requirement: A restart changes nothing else
Asking for or performing a restart SHALL NOT add a comment or a status change, start a round, start an agent turn, or withdraw an approval. Reports of the preview state alone SHALL NOT change the request's activity time.

#### Scenario: Restart during review
- **WHEN** a member restarts the preview of a request in round 2
- **THEN** the thread and the round are as before

#### Scenario: Heartbeat
- **WHEN** the runner reports Running again every 20 seconds
- **THEN** the request does not move in the list and is not in `list_changes`

### Requirement: Log lines only for admins
A crashed preview MAY carry the last lines of its output, at most 40 lines and 4000 characters. Only instance admins SHALL receive them in the console. They SHALL be left out of agent reads of the request, shown as plain text, and deleted at the next report that is not Crashed.

#### Scenario: Admin
- **WHEN** an admin opens a request whose preview crashed
- **THEN** the last log lines are available, closed until opened

#### Scenario: Member
- **WHEN** a member who is not an admin opens it
- **THEN** the response contains no log lines

#### Scenario: Recovered
- **WHEN** the preview is Running again
- **THEN** the stored lines are gone
