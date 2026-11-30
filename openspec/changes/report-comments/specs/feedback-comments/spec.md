# Spec Delta

## MODIFIED Requirements

### Requirement: Comment thread
Each feedback item SHALL have a thread of comments in the order they were posted (the console lists them newest first, MCP digests oldest first). A comment SHALL be either a plain comment or a report (see Report comments), have a body (a plain comment's of 1 to 4000 characters, a report's note of 1 to 10,000), an author kind (`user` or `agent`), an author name and a creation time. Comments SHALL be immutable once posted.

#### Scenario: Member comments
- **WHEN** a project member posts "Do you want the button or the link restyled?" on an item
- **THEN** the thread shows it as a user comment with their name and time

#### Scenario: Empty or oversized body
- **WHEN** a comment with an empty body, or one over 4000 characters, is posted
- **THEN** it is rejected and the thread is unchanged

#### Scenario: Original request is the first comment
- **WHEN** a request is created from a report
- **THEN** its thread starts with that report as the first comment, authored by the reporter

#### Scenario: Non-member
- **WHEN** a non-member requests or posts to an item's thread
- **THEN** the response is 404 and nothing of the item is revealed

### Requirement: Thread display
The console item page SHALL show the original request (the first comment) pinned at the top, then the thread with the composer for members at the top of it and the other comments under the composer, newest first, a report comment showing its note and its own captures. Agent and user comments SHALL be visually distinguished. Bodies SHALL be shown as plain text with `[imgN]` tokens rendered as the image.

#### Scenario: Plain text only
- **WHEN** a comment body contains HTML or Markdown
- **THEN** it is shown literally and nothing is interpreted or executed

## ADDED Requirements

### Requirement: Report comments
A comment SHALL be able to be a report: its body is the report's note, and it carries the page URL, report time and release, and captures (point captures with marked elements, or recordings) numbered from 1 within that comment, so `[n]` in a report's note refers to that comment's own capture n. A request's first comment SHALL be its original report. Later report comments SHALL belong to the same request and SHALL leave an approval in place, like any comment by a person. A report comment SHALL be created only by report ingestion in this version.

#### Scenario: Numbering per report
- **WHEN** the original report has captures 1 and 2 and a later report comment has a capture 1
- **THEN** `[1]` in the later note refers to the later comment's capture, not the original's

#### Scenario: Original request
- **WHEN** a person sends a report from a page
- **THEN** a request exists whose first comment is that report, with its note and captures

#### Scenario: Approval stays
- **WHEN** a report comment is added to an approved request
- **THEN** the request stays approved

#### Scenario: Plain comments unaffected
- **WHEN** a member posts a plain comment
- **THEN** it has no captures and behaves as before
