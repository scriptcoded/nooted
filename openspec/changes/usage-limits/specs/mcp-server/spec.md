## ADDED Requirements

### Requirement: Usage tool for the runner
`sync_usage` SHALL take a project id and optionally the plan's usage (percent and reset time of each window, and when read) or a statement that it is unknown. It SHALL store what it is given, and return the project's two settings and the items with a pending Run anyway. It SHALL require `feedback.collaborate`, project visibility and an instance admin. It SHALL change no request.

#### Scenario: Runner reports usage
- **WHEN** an admin's runner calls it with 34% weekly use and its reset time
- **THEN** the Agent page shows 34% and the call returns the settings

#### Scenario: Member's agent
- **WHEN** a connection of a member who isn't an admin calls it
- **THEN** the tool returns an error, and nothing is stored or returned

### Requirement: Held activity
`set_agent_activity` SHALL accept the state `held` with a reason (`five_hour` or `weekly`) and the expected start time. It SHALL count as stale like any other state. The reason and time SHALL be returned with the request to everyone who can see it, without usage figures.

#### Scenario: Held report
- **WHEN** the runner reports a request held by the weekly limit until Thursday 11:48
- **THEN** the console has that reason and time, and the request's activity time and status are unchanged

#### Scenario: Missing reason
- **WHEN** `held` is reported without a reason
- **THEN** the tool returns an error and the activity is unchanged
