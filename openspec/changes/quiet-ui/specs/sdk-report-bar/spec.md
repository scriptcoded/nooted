## ADDED Requirements

### Requirement: Docked bar
The report UI SHALL be a bar docked to one of the page's four edges, and never float free. It SHALL be movable by dragging and with the arrow keys, and SHALL remember its place per app and device. On phones it SHALL be full width, at the top or bottom. The bar SHALL NOT move when the drawer opens or closes.

#### Scenario: Arrow keys
- **WHEN** the grip has focus and an arrow key is pressed past the end of an edge
- **THEN** the bar moves to the next edge

#### Scenario: Reduced motion
- **WHEN** the system asks for reduced motion
- **THEN** the bar jumps instead of gliding

### Requirement: Hide to a tab
Hiding the bar SHALL leave a small tab named nooted, with a sign for a kept draft. Pressing it SHALL bring back the bar or the drawer, whichever was hidden.

#### Scenario: Hidden with a draft
- **WHEN** the bar is hidden while a note is written
- **THEN** the tab shows a pencil and its accessible name says a draft is kept

### Requirement: Drafts are kept
A draft and its captures SHALL survive closing the drawer, hiding the bar, sign-in, a failed send and a page reload in the same tab.

#### Scenario: Reload
- **WHEN** the page reloads with a written note and a capture
- **THEN** both are back in the drawer

### Requirement: Sending states in the bar
While signed out, sending, failed or waiting to send, the bar SHALL say so and offer the one thing to do in place of Screenshot and Record.

#### Scenario: Failed
- **WHEN** a report can't be sent
- **THEN** the bar says "Couldn’t send", offers Try again, and the draft is kept

### Requirement: Recordings show elapsed time
Recording SHALL show the elapsed time, and never a countdown.

#### Scenario: Recording
- **WHEN** a recording has run for 13 seconds
- **THEN** the bar says "Recording 0:13" with Cancel and Stop

### Requirement: Bar sizes follow the pointer
With a mouse the bar SHALL be 420 by 49 px, or 50 by 352 px on a side. With a coarse pointer it SHALL be 56 px high with buttons of at least 44 px, except the one action inside the bar (40 px). Docking and dragging SHALL use the bar's real size.

#### Scenario: Corners
- **WHEN** the user drags the bar towards any corner
- **THEN** it reaches that corner without a gap
