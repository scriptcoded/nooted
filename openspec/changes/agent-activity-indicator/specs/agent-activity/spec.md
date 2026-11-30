# Spec Delta

## Purpose

Lets a person see at a glance whether an agent is working on a change request, what it is doing and for how long, and whether the runner that reports it is still alive, without any of that being mistaken for activity on the request itself.

## ADDED Requirements

### Requirement: Activity states
A request SHALL have at most one current agent activity: a state from a fixed set (`queued`, `thinking`, `implementing`, `starting_preview`, `testing`, `releasing`, `waiting`, `needs_attention`), a detail line of at most 120 plain-text characters, the time the state began, and the time of the last report. The states `thinking`, `implementing`, `starting_preview`, `testing` and `releasing` mean work is in progress; `queued`, `waiting` and `needs_attention` mean it is not.

#### Scenario: Unknown state
- **WHEN** a report names a state outside the set
- **THEN** it is rejected and the current activity is unchanged

#### Scenario: Overlong detail
- **WHEN** a report has a detail over 120 characters
- **THEN** it is rejected

### Requirement: Reporting activity
`set_agent_activity` SHALL take an item id, a state (or `clear`) and an optional detail, and record it as the item's current activity. It SHALL require the `feedback.collaborate` scope and follow the project scope. Reporting the same state again SHALL refresh the last-report time and keep the time the state began; reporting a different state SHALL restart it. `clear` SHALL remove the activity.

#### Scenario: Report work
- **WHEN** the runner reports `implementing` with "Making the change" for an item
- **THEN** the item's activity is `implementing` with that detail, beginning now

#### Scenario: Heartbeat
- **WHEN** the same state is reported again 20 seconds later
- **THEN** the state's start time is unchanged and the last-report time is refreshed

#### Scenario: Clear
- **WHEN** the runner reports `clear`
- **THEN** the item has no activity

#### Scenario: Missing scope
- **WHEN** a token with only read and write access calls `set_agent_activity`
- **THEN** the call fails with an insufficient-scope error and nothing changes

#### Scenario: Other project
- **WHEN** an agent reports activity for an item in a project its user cannot see
- **THEN** the tool returns a not-found error

### Requirement: Activity is not request activity
Reporting or clearing activity SHALL NOT change the request's activity time, SHALL NOT make the item appear in `list_changes`, SHALL NOT withdraw an approval and SHALL NOT count as a comment. Activity SHALL be removed with its item.

#### Scenario: Approved while the runner reports
- **WHEN** a request is Approved and the runner keeps reporting `waiting` or `releasing`
- **THEN** the request stays Approved and `list_changes` shows no new activity for it

#### Scenario: Heartbeats do not wake the poller
- **WHEN** only activity reports arrive for an item
- **THEN** a `list_changes` call with the previous position returns nothing for it

### Requirement: Freshness
Activity with no report for 60 seconds SHALL be stale. The console API SHALL mark it stale, and a stale entry SHALL NOT be shown as work in progress or as waiting. Activity SHALL also be treated as absent once its request is Done or Dismissed.

#### Scenario: Runner stops
- **WHEN** the runner stops reporting while the last state was `implementing`
- **THEN** after 60 seconds the console shows that the runner is not responding and when it was last seen, not "implementing"

#### Scenario: Finished request
- **WHEN** a request becomes Done
- **THEN** the console shows no activity for it

### Requirement: Indicator on the request page
The console request page SHALL show the current activity as a banner: a spinner and the state's label for the working states, a static marker for `queued`, `waiting` and `needs_attention`, the detail line, and the time since the state began. A stale entry SHALL show "Runner not responding" with the last-seen time. While the page is open it SHALL refresh the activity on its own within a few seconds, without a manual reload.

#### Scenario: Watch it change
- **WHEN** the runner moves a request from `thinking` to `implementing` while the page is open
- **THEN** the banner changes within a few seconds and the elapsed time restarts

#### Scenario: Waiting for the person
- **WHEN** the runner reports `waiting` with "Waiting for your reply"
- **THEN** the banner shows that, without a spinner

#### Scenario: No activity
- **WHEN** a request has no activity
- **THEN** no banner is shown

### Requirement: Indicator in the request list
The console request list SHALL show a chip per request with the current activity's label (a spinner for working states, a marker for the others, an "offline" marker when stale) and SHALL refresh on its own while any listed request has fresh activity.

#### Scenario: Several requests
- **WHEN** one request is `implementing` and another is `waiting`
- **THEN** the list shows each chip and updates them without a reload

### Requirement: Access and rendering
Activity SHALL be visible only to members of the request's project. The detail line SHALL be shown as plain text.

#### Scenario: Non-member
- **WHEN** a non-member requests an item's detail
- **THEN** the response is 404 and reveals nothing, activity included
