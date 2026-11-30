# feedback-status Specification

## Purpose
Gives each change request a status from a fixed set, so people and agents can track which requests are open, being worked on, done or dismissed.

## Requirements

### Requirement: Defined statuses
A feedback item's status SHALL be one of New, In progress, Approved, Done or Dismissed (`new`, `in_progress`, `approved`, `done`, `dismissed`). New reports SHALL start as New. The system SHALL reject any other value. `approved` SHALL be set only by the Approve action (see `feedback-approval`), never by a plain status change.

#### Scenario: New report
- **WHEN** a report is accepted
- **THEN** its item has status New

#### Scenario: Unknown status
- **WHEN** a status change to `archived` is requested
- **THEN** it is rejected and the status is unchanged

#### Scenario: Approved through a status change
- **WHEN** a plain status change to `approved` is requested, from the console or MCP
- **THEN** it is rejected and the status is unchanged

### Requirement: Change status in the console
Project members SHALL be able to change an item's status from its console page, to any status except `approved`. The list SHALL show each item's status.

#### Scenario: Member changes status
- **WHEN** a member sets an item to In progress on its page
- **THEN** the page and the feedback list show In progress

#### Scenario: Non-member
- **WHEN** a non-member requests a status change for an item
- **THEN** the response is 404 and the status is unchanged
