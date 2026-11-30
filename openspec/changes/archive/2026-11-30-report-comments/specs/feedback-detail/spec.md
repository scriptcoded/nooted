# Spec Delta

## MODIFIED Requirements

### Requirement: Item detail page
Each feedback item SHALL have a console page showing its original report (note, reporter, page URL, report time, device and viewport, release if any, and captures) pinned at the top as the Original request, then its status and the thread of comments, any of which may be a report with its own captures. Only project members SHALL be able to open it; for anyone else the page SHALL show a not-found state that reveals nothing about the item.

#### Scenario: Member opens an item
- **WHEN** a member opens a feedback item from the list
- **THEN** the item's note, metadata and captures are shown

#### Scenario: Non-member
- **WHEN** a non-member opens the URL of an item in another project
- **THEN** the page shows a not-found state and nothing of the item, and the item's APIs answer 404

### Requirement: Note references
The note of a report (the original request or a later report comment) SHALL be shown with each `[n]` token rendered as a reference to capture n of that same report. Activating a reference SHALL bring that capture into view and highlight it.

#### Scenario: Jump to a capture
- **WHEN** a member clicks the reference "[2]" in the note
- **THEN** capture 2 is scrolled into view and briefly highlighted

### Requirement: Capture display
Each capture of a report SHALL be listed, under that report's note, with its number, a thumbnail of its final frame, its page URL and capture time. A point capture's thumbnail SHALL be framed around its selected elements, which are highlighted, and each selected element SHALL be described by name, role, text excerpt and selector. A recording SHALL show its duration.

#### Scenario: Point capture
- **WHEN** an item has a capture with one selected "Add to cart" button
- **THEN** the capture shows a thumbnail around that button with it highlighted, and lists "Add to cart" with its role and selector

#### Scenario: Whole page
- **WHEN** a point capture has no selected elements
- **THEN** it shows a thumbnail of the page and says "Whole page"

### Requirement: Item and capture API
The console API SHALL provide, to project members only, an item's detail (its metadata and its comments, each report comment with its metadata and capture summaries without events) and, separately, the events of one capture of one report comment. Both SHALL answer 404 for non-members, unknown items, unknown comments, comments that are not reports and unknown capture numbers. Responses SHALL be cacheable, since stored reports never change.

#### Scenario: Detail without events
- **WHEN** a member requests an item's detail
- **THEN** each report comment in the response contains each capture's number, URL, capture time, viewport, scroll, recording flag, duration and selected elements, and no rrweb events

#### Scenario: Capture events
- **WHEN** a member requests the events of capture 2 of a report comment
- **THEN** the response contains exactly that capture's rrweb events

#### Scenario: Unknown capture
- **WHEN** a member requests capture 5 of a report comment with two captures
- **THEN** the response is 404

#### Scenario: Not a report
- **WHEN** a member requests captures of a comment that is not a report
- **THEN** the response is 404
