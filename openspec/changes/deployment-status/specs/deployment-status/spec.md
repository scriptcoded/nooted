## Purpose
Keeps, apart from a request's status, whether its merged change is running on dev and in production, and shows it.

## ADDED Requirements

### Requirement: Merge commit is kept
The system SHALL store the merge commit reported for a request, apart from its status. Reporting the same commit again SHALL change nothing; a different commit SHALL replace the record and forget what was seen. A status change away from Done SHALL remove the record. Deployment reports SHALL NOT change status, approval or the request's activity time.

#### Scenario: Released
- **WHEN** a merge commit is reported for a request
- **THEN** the request keeps it, and its status and activity time are unchanged

#### Scenario: Reopened
- **WHEN** a Done request with a merge record is set to In progress
- **THEN** the record is removed and nothing about deployment is shown

#### Scenario: Marked Done by hand
- **WHEN** a request without a merge record is set to Done
- **THEN** it has no deployment

### Requirement: Deployment tools
MCP SHALL offer `record_merge` (request, full commit hash), `set_deployment` (request, release model, and optionally whether dev and production include it) and `list_deployments` (a project's Done requests with a record not yet seen in production, or first seen there within 7 days; newest 200). The first two SHALL require `feedback.collaborate`. A value left out SHALL stay as it was. `set_deployment` SHALL be refused without a record or when the request is not Done.

#### Scenario: Without permission
- **WHEN** an agent without `feedback.collaborate` calls `set_deployment`
- **THEN** it is refused and nothing changes

#### Scenario: Another project's request
- **WHEN** the caller cannot see the request's project
- **THEN** the answer is the same as for a missing request

#### Scenario: Only one environment reported
- **WHEN** `set_deployment` gives production but leaves out dev
- **THEN** what was stored for dev is unchanged

#### Scenario: Long in production
- **WHEN** a request was first seen in production 8 days ago and is still there
- **THEN** `list_deployments` leaves it out

### Requirement: First time live
The system SHALL keep the first time each merge record was seen live on dev and in production, and SHALL NOT clear or move either while the record exists. Exactly one report SHALL be the one that first set each. "Live on dev" as an event SHALL occur only when the request was not already in production after that report.

#### Scenario: Seen on dev
- **WHEN** dev is first reported to include the merge
- **THEN** that report, and no later one, counts as the request going live on dev

#### Scenario: Flapping
- **WHEN** dev is reported included, then not, then included again
- **THEN** the current value follows each report and there is still one event

#### Scenario: Both at once
- **WHEN** the first report says both dev and production include the merge
- **THEN** only going live in production counts as an event

### Requirement: Console shows deployment
For a Done request with a reported release model, the request page and sidebar SHALL word and group it from the current dev and production values: "Live in production" in "In production", or for `github_release` live only on dev in "On dev only". Without one they SHALL say "Merged" or "Done" and mention no environment. The console SHALL pick up changes without a reload.

#### Scenario: On dev only
- **WHEN** a `github_release` request is on dev and not in production
- **THEN** the page says "Merged and live on dev" and the sidebar lists it under "On dev only"

#### Scenario: Rolled back
- **WHEN** production stops including the merge
- **THEN** the request leaves "In production" and no longer says it is live there

#### Scenario: Merged before this
- **WHEN** a request was released before merge commits were kept
- **THEN** it says "Merged"
