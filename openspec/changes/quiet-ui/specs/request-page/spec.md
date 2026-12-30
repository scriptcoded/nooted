## ADDED Requirements

### Requirement: Sidebar grouped by what needs you
The request page SHALL list the project's requests in groups, "Needs you" first, then "Agent working". On narrow screens the list SHALL be behind a button whose name says how many need you. Project settings SHALL be shown to admins only.

#### Scenario: Phone
- **WHEN** the page is 760 px wide or less
- **THEN** the sidebar is hidden and the button's name is "Open the request list. 2 need you"

### Requirement: Status box with the next step
One box SHALL hold the state, the comment field and the actions for that state. A disabled action SHALL say why.

#### Scenario: Agent question
- **WHEN** a New request waits for a reply
- **THEN** the box shows the agent's question, an answer field, Start work, and a menu with "Send but don't start work"

#### Scenario: Approve while working
- **WHEN** the agent is working
- **THEN** Approve can't be pressed and the text below says it can when the agent is done

#### Scenario: Preview broken
- **WHEN** a request in review has no working preview
- **THEN** approving is offered as "Approve regardless" in a menu, not as a main action

### Requirement: Thread in rounds
The thread SHALL be split into rounds, newest first, with the original request last. Older rounds SHALL be collapsed to one line. A capture number SHALL open the capture of the same report. Approvals and withdrawn approvals SHALL be shown where they happened.

#### Scenario: Request from before status changes were recorded
- **WHEN** no start is recorded
- **THEN** the comments are shown as one conversation without round numbers

### Requirement: Sizes follow the pointer
Rows, buttons, fields and text SHALL be compact with a mouse and large with a coarse pointer. The width of the window SHALL NOT change them. The sizes SHALL be defined once, in the shared tokens.

#### Scenario: Mouse
- **WHEN** the console is used with a mouse, in a window of any width
- **THEN** sidebar rows are 32 px high, buttons and fields 36 px

#### Scenario: Touch
- **WHEN** the console is used on a touch screen
- **THEN** rows, buttons and fields are at least 44 px high, and text fields use at least 16 px text

#### Scenario: Comment field
- **WHEN** the comment field is empty
- **THEN** it is one line high, grows with the text up to 8 lines, and shrinks back when cleared
