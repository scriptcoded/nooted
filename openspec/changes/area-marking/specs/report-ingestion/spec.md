# Spec Delta

## MODIFIED Requirements

### Requirement: Capture validation
Each capture SHALL have a number from 1 to 10 that is unique in the report, a URL, a capture time, the viewport size, the scroll position, rrweb events that include a full snapshot, and 0 to 20 marked-element descriptions. Every `[n]` token in the note SHALL refer to a capture in the report. The system SHALL reject reports that break these rules with 400.

#### Scenario: Token without capture
- **WHEN** the note contains "[3]" and the report has captures 1 and 2
- **THEN** the response is 400

#### Scenario: Duplicate capture number
- **WHEN** two captures in a report both have number 1
- **THEN** the response is 400

#### Scenario: Capture without snapshot
- **WHEN** a capture's events contain no full snapshot
- **THEN** the response is 400

#### Scenario: Unreferenced capture
- **WHEN** a report has captures 1 and 2 and the note only mentions "[1]"
- **THEN** it is accepted

## ADDED Requirements

### Requirement: Area validation
A capture SHALL be able to carry 0 to 10 areas, each a rectangle in page coordinates with finite, non-negative position and positive size, and optionally a description of the element that holds it. A recording SHALL carry none. The system SHALL reject a report that breaks these rules with 400. A capture without areas, as sent or stored before, SHALL be read as having none.

#### Scenario: Areas accepted
- **WHEN** a screenshot carries two valid areas
- **THEN** the report is accepted and both are returned with the capture

#### Scenario: Invalid areas
- **WHEN** a report has 11 areas in a capture, an area of zero width, or an area in a recording
- **THEN** the response is 400 and nothing is stored

#### Scenario: Stored report without areas
- **WHEN** a report stored before areas existed is opened
- **THEN** its captures and elements are shown as before
