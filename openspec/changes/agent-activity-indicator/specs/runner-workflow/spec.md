# Spec Delta

## ADDED Requirements

### Requirement: Reports its activity
The runner SHALL report each tracked request's current activity to Nooted (see `agent-activity`), writing the state and detail itself from the request's phase and never from agent text: `queued` while it waits for a free slot, `thinking` during triage and discussion turns, `starting_preview` while the preview boots, `implementing` during implementation turns, `testing` while the release tests run, `releasing` while it merges and pushes, `waiting` when it is waiting for a person (a reply, the go-ahead or approval), and `needs_attention` with a short reason. It SHALL re-send the current activity at least every 20 seconds while the request is tracked and SHALL clear it when the request is torn down or the runner shuts down cleanly.

#### Scenario: Turn in progress
- **WHEN** an implementation turn is running
- **THEN** the request's activity is `implementing` and is refreshed at least every 20 seconds until the turn ends

#### Scenario: Waiting for a reply
- **WHEN** the agent has asked a question and the turn has ended
- **THEN** the activity becomes `waiting` with a detail saying it is waiting for the person

#### Scenario: Teardown
- **WHEN** a request is dismissed and torn down
- **THEN** its activity is cleared

#### Scenario: Reporting fails
- **WHEN** Nooted is unreachable or rejects an activity report
- **THEN** the runner logs it once per outage and carries on with the work

#### Scenario: Agent text is not shown
- **WHEN** the agent's comment contains text that looks like a status
- **THEN** the reported detail is unaffected, because the runner composes it
