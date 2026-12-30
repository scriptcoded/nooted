## ADDED Requirements

### Requirement: Waiting group
The sidebar SHALL list held requests in a group "Waiting", after "Needs you" and before "Agent working". They SHALL NOT count as needing the viewer.

#### Scenario: One held request
- **WHEN** a request is held and another needs the viewer
- **THEN** the held one is under "Waiting" and the count of those that need you is 1

### Requirement: Actions on a held request
The status box of a held request SHALL keep the comment field and Open preview when there is a preview. Admins SHALL also get "Run anyway". When an earlier round has been reviewed, Approve SHALL be offered. Members SHALL NOT see Run anyway.

#### Scenario: Admin
- **WHEN** an admin opens a held request and presses "Run anyway"
- **THEN** the button can't be pressed again and the title says "Starting now" until the runner reports the step

#### Scenario: Member
- **WHEN** a member opens a held request
- **THEN** there is no "Run anyway" button

#### Scenario: Approve the earlier round
- **WHEN** round 2 is held and a member presses Approve
- **THEN** the reviewed change of round 1 is tested and merged

### Requirement: Agent settings page
Admins SHALL have a page Project settings > Agent with the 5-hour and weekly usage in percent, their marks and the two settings. The weekly bar SHALL show the even pace as a dotted line, the mark as a solid line and the lead between them shaded, each also named in text. The page SHALL NOT show money.

#### Scenario: Current figures
- **WHEN** an admin opens the page while the runner reports usage
- **THEN** both percentages, the marks and the weekly reset day and time are shown

#### Scenario: Unknown or old
- **WHEN** no usage is known, or the latest figures are more than 15 minutes old
- **THEN** the page says "Usage unknown", or says when the figures were read

#### Scenario: Member opens the address
- **WHEN** a member opens the Agent page by its address
- **THEN** no figures or settings are shown, only that they are for admins

#### Scenario: Phone
- **WHEN** the page is used at 390 px width with a touch screen
- **THEN** nothing scrolls sideways and both settings can be changed
