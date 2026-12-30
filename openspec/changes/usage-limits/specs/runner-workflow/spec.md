## ADDED Requirements

### Requirement: Held steps
A step that needs the agent (a first reply, an answer to comments, a round of work) SHALL wait while `usage-limits` says so. The runner SHALL report the request as held with the reason and expected start, check again at least every 5 minutes and at that time, and start the step by itself. Comments made meanwhile SHALL all be handled by that step.

#### Scenario: Starts by itself
- **WHEN** a held step's time arrives and the limit no longer holds
- **THEN** the agent starts without anyone doing anything

#### Scenario: Time moves
- **WHEN** the plan's owner uses more of the weekly limit while a step waits
- **THEN** the request shows a later time after the next check

#### Scenario: Start work on a held request
- **WHEN** a member presses Start work on a New request whose reply is held
- **THEN** the request is In progress, the work waits for the same limits, and the preview doesn't need to start yet

#### Scenario: Dismissed while held
- **WHEN** a member dismisses a held request
- **THEN** it is torn down at once

### Requirement: Held requests survive restarts
Held state SHALL be kept across a runner restart. A held request in review SHALL get its preview back as usual while it waits. A held request SHALL keep its place under the concurrency limit, and a request still waiting for a place SHALL be shown as held while the limits hold. Run anyway SHALL work for both.

#### Scenario: Restart while held
- **WHEN** the runner restarts while a new round of a reviewed request is held
- **THEN** the preview starts again, the round still waits, and it starts later with the comments

#### Scenario: Queued request
- **WHEN** all places are taken by held requests and an admin runs a further, queued request anyway
- **THEN** that request gets a worktree and its step starts
