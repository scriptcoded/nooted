# Spec Delta

## Purpose

Lets an admin stop the agent from starting more work, without cutting off what it is doing.

## ADDED Requirements

### Requirement: Pausing and resuming
Instance admins SHALL be able to pause and resume agent work for the whole instance. The pause SHALL survive restarts of the server and the runner and SHALL last until an admin resumes. Every signed-in user SHALL be able to read whether work is paused, who paused it and when. Only admins MAY change it, checked on the server. No agent tool SHALL change it.

#### Scenario: Admin pauses
- **WHEN** an admin pauses agent work
- **THEN** every signed-in user can see that it is paused, by whom and since when

#### Scenario: Member tries to pause
- **WHEN** a user who is not an admin asks the server to pause or resume
- **THEN** the server responds with 403 and nothing changes

#### Scenario: Restart while paused
- **WHEN** the server and runner restart while work is paused
- **THEN** work is still paused

### Requirement: A pause holds new steps
While paused, the runner SHALL start no agent step: no first reply, no reply to a comment and no round of work. Each is held as under usage limits, with the reason "paused" and no end time. A running step SHALL finish and be recorded as usual. What a usage limit never holds, a pause doesn't either: tests, merging after approval and starting a preview.

#### Scenario: Pause during a round
- **WHEN** work is paused while the agent is building
- **THEN** the step finishes, its changes are committed and its comment is posted, and no further step starts

#### Scenario: Comment while paused
- **WHEN** a member comments while work is paused
- **THEN** the comment is kept, and the request is held as paused

#### Scenario: Approval while paused
- **WHEN** a member approves a reviewed request while work is paused
- **THEN** it is tested and merged as usual

### Requirement: Resuming
After a resume, held steps SHALL start by themselves within one poll interval, with everything commented in the meantime. Other holds still apply. A held request SHALL NOT be startable with "Run anyway" while work is paused.

#### Scenario: Resume
- **WHEN** an admin resumes and a request has two comments made during the pause
- **THEN** one step starts that gets both comments

#### Scenario: Also over a usage limit
- **WHEN** an admin resumes while a usage limit is reached
- **THEN** the request stays held, now with the limit's reason

#### Scenario: Run anyway while paused
- **WHEN** work is paused
- **THEN** "Run anyway" is not offered, and the server refuses it
