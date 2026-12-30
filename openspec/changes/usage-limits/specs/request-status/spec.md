## ADDED Requirements

### Requirement: Waiting for a limit
A held request that isn't Approved, Done or Dismissed SHALL be titled "Waiting until" with the day and time in the viewer's time zone, with a clock icon, and SHALL belong to "Waiting". The text SHALL say what starts by itself and why in plain words. It SHALL NOT contain a percentage, "pace" or "mark".

#### Scenario: Round held by the week
- **WHEN** round 2 is held by the weekly limit until Wednesday 23:00
- **THEN** the title is "Waiting until Wednesday, around 23:00" and the text is "Round 2 starts by itself then. The agent has a weekly limit, and a lot of it is already used, so new work is being spread out. You can still comment."

#### Scenario: Reply held by the 5-hour limit
- **WHEN** a New request's reply is held until 16:10 today
- **THEN** the title is "Waiting until around 16:10", the text begins "The agent replies by itself then." and Start work is still offered

#### Scenario: Time has passed
- **WHEN** the expected time is in the past and the request is still held
- **THEN** the title is "Waiting, starting soon"

#### Scenario: Runner silent
- **WHEN** a held request's report is older than 60 seconds
- **THEN** the state is "Runner not responding" and no start time is promised
