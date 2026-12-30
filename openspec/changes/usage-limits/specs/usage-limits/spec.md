## Purpose

Keeps agent work from using up the Claude plan the runner works on: new steps wait when the 5-hour or weekly limit is reached, and admins see and set the marks.

## ADDED Requirements

### Requirement: New agent work waits at a mark
Before every agent step the runner SHALL read the plan's usage and compute both marks again. When usage is at or above a mark, the step SHALL NOT start. A running step SHALL always finish. Tests, merging after approval, and starting or restarting a preview SHALL NOT wait.

#### Scenario: Below both marks
- **WHEN** the 5-hour usage is 59% with a mark of 60, and weekly usage is under its mark
- **THEN** the step starts

#### Scenario: Mark reached during a step
- **WHEN** usage passes a mark while the agent is working
- **THEN** that step finishes and the next one waits

#### Scenario: Approval while limits are reached
- **WHEN** a member approves a reviewed request while both marks are reached
- **THEN** it is tested and merged at once

### Requirement: The 5-hour mark
The 5-hour mark SHALL be fixed, 60% unless an admin changed it. A step held by it SHALL wait until the 5-hour reset that the plan reports.

#### Scenario: Held until the reset
- **WHEN** usage is 70% at 14:00, the mark is 60 and the window resets at 16:10
- **THEN** the step waits until 16:10

### Requirement: The weekly mark
The weekly mark SHALL be the smaller of 95 and the percent of the week that has passed plus the "ahead of pace" setting (15 unless changed). The week SHALL be the 7 days ending at the weekly reset the plan reports. A held step SHALL start when the mark passes the usage, or at the reset if that is sooner.

#### Scenario: Day 2
- **WHEN** the week began Tuesday 29 Dec at 01:00, it is Wednesday 14:00, usage is 50% and the setting is 15
- **THEN** the mark is 37 and the step waits until Thursday 31 Dec at 11:48

#### Scenario: Day 1
- **WHEN** 8 hours of the week have passed and usage is 20%
- **THEN** the step waits until 24 minutes later

#### Scenario: Above the cap
- **WHEN** usage is 96% on Sunday and the reset is Tuesday at 01:00
- **THEN** the step waits until Tuesday at 01:00

#### Scenario: New week
- **WHEN** the weekly reset passes
- **THEN** usage counts as the new window's, the mark starts again at the setting, and a step held only by the old week starts

### Requirement: Both limits
When both limits hold a step, it SHALL wait until the later of the two times, and the reason shown SHALL be that of the limit with the later time.

#### Scenario: 5-hour is later
- **WHEN** the 5-hour limit holds until 16:10 and the weekly limit until 15:38
- **THEN** the step waits until 16:10

#### Scenario: Weekly is later
- **WHEN** the 5-hour limit holds until 16:10 and the weekly limit until Thursday 11:48
- **THEN** the step waits until Thursday 11:48

### Requirement: Usage that can't be read
When usage can't be read, the runner SHALL use the last figures it got, from an earlier reading or from an agent step, counting a window whose reset has passed as unused. With no figures at all, steps SHALL start, and the Agent page SHALL say that usage is unknown. The per-request cost limit SHALL apply as before.

#### Scenario: Reading fails once
- **WHEN** the reading fails and the last figures hold the step until 16:10
- **THEN** it waits until 16:10

#### Scenario: Old figures after the reset
- **WHEN** the reading keeps failing and the reset of the last figures has passed
- **THEN** the step starts

#### Scenario: Nothing known
- **WHEN** usage has never been read, for example when Claude is used with an API key
- **THEN** work starts as before and admins see "Usage unknown"

### Requirement: Run anyway
An instance admin SHALL be able to let one agent step of one held request start despite the limits. The server SHALL refuse anyone else, and SHALL refuse a request that isn't held by a limit. The next step SHALL be checked again. No agent tool SHALL be able to do this.

#### Scenario: Admin runs a held request
- **WHEN** an admin presses "Run anyway"
- **THEN** that request's waiting step starts, and other held requests keep waiting

#### Scenario: Member calls the address
- **WHEN** a member who isn't an admin sends the Run anyway request directly
- **THEN** the server responds 403 and the request keeps waiting

#### Scenario: Not held
- **WHEN** an admin sends it for a request that is working, finished or whose runner isn't responding
- **THEN** the server responds 409 and nothing changes

#### Scenario: Next round
- **WHEN** a step started with Run anyway has finished and a member comments while the limit is still reached
- **THEN** the new round waits

### Requirement: Limit settings
Each project SHALL have a 5-hour mark (whole number 1 to 100, default 60) and an "ahead of pace" amount (0 to 100, default 15). Only instance admins SHALL be able to read or change them and the usage figures. A change SHALL apply to held steps without a restart.

#### Scenario: Mark raised
- **WHEN** a step waits at a 5-hour usage of 70% and an admin sets the mark to 80
- **THEN** it starts without waiting for the reset

#### Scenario: Member
- **WHEN** a member asks the server for a project's usage or tries to change a mark
- **THEN** the server responds 403

#### Scenario: Invalid value
- **WHEN** an admin saves a 5-hour mark of 0 or 101
- **THEN** the server responds 400 and the mark is unchanged
