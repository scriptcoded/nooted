# Spec Delta

## MODIFIED Requirements

### Requirement: Report comments
A comment SHALL be able to be a report: its body is the report's note, and it carries the page URL, report time and release, and captures (point captures with marked elements, or recordings) numbered from 1 within that comment, so `[n]` in a report's note refers to that comment's own capture n. A request's first comment SHALL be its original report. Later report comments SHALL belong to the same request and SHALL leave an approval in place, like any comment by a person. A report comment SHALL be created only by report ingestion: from an ordinary upload token as the first comment of a new request, or from a preview token as a later comment on the token's request.

#### Scenario: Numbering per report
- **WHEN** the original report has captures 1 and 2 and a later report comment has a capture 1
- **THEN** `[1]` in the later note refers to the later comment's capture, not the original's

#### Scenario: Original request
- **WHEN** a person sends a report from a page
- **THEN** a request exists whose first comment is that report, with its note and captures

#### Scenario: Approval stays
- **WHEN** a report comment is added to an approved request
- **THEN** the request stays approved

#### Scenario: Report from a preview
- **WHEN** a member sends a report from a preview they opened from the request page
- **THEN** the request gains a report comment authored by that member, with the report's note and its own captures numbered from 1

#### Scenario: Plain comments unaffected
- **WHEN** a member posts a plain comment
- **THEN** it has no captures and behaves as before
