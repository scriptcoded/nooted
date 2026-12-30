## MODIFIED Requirements

### Requirement: Sign-in state
When there is no valid upload token for the project, the bar and its drawer SHALL offer "Sign in" in place of the note form and the capture actions. A token is valid if it is stored for this tab and project and has not expired. Signing in SHALL NOT send a draft the user has not sent.

#### Scenario: No token
- **WHEN** the drawer opens in a tab that has never signed in
- **THEN** it shows the sign-in button and no note form

#### Scenario: Valid token
- **WHEN** the drawer opens with an unexpired token stored for this tab
- **THEN** the note form is shown directly

### Requirement: Note form
The drawer SHALL have a multiline note field labelled "What should change?" (required, at most 10,000 characters), the "Screenshot" and "Record" capture actions, the list of captures, and Send. Finishing a capture SHALL insert a token `[n]` at the cursor position the note had when the capture started. Removing a capture SHALL remove its tokens. Send SHALL be disabled while the note is empty. Closing the drawer SHALL keep the note and captures.

#### Scenario: Empty note
- **WHEN** the note is empty or whitespace
- **THEN** Send is disabled

#### Scenario: Cancel
- **WHEN** the user taps Cancel while the report is being sent
- **THEN** the form is back with the note and captures, and nothing is queued

#### Scenario: Inline capture
- **WHEN** the user types "If I click ", taps "Screenshot", selects a button, taps Done and types "I want a confirmation"
- **THEN** the note reads "If I click [1] I want a confirmation" and capture 1 is listed below it

#### Scenario: Remove capture
- **WHEN** the user removes capture 1 from a note containing "[1]"
- **THEN** the capture is gone, "[1]" is removed from the note, and later captures keep their numbers

#### Scenario: Note kept during capture
- **WHEN** the user starts a capture and returns with Done, Stop or Cancel
- **THEN** the note text is unchanged apart from any inserted token

#### Scenario: Unknown token
- **WHEN** the note contains "[2]" and the report has no capture 2
- **THEN** Send is disabled and the drawer explains that [2] has no capture

### Requirement: Send outcome
After Send, the bar SHALL say whether the report was sent, is waiting on the device to be sent, was refused, or needs a new sign-in. Sending SHALL go on with the drawer closed and SHALL be cancellable. A waiting report SHALL be editable while the page that wrote it is open and it has not been sent. Signing in after the token was rejected SHALL send the same report.

#### Scenario: Uploaded
- **WHEN** the upload succeeds
- **THEN** the drawer shows "Sent" and offers to request another change

#### Scenario: Offline
- **WHEN** the device is offline
- **THEN** the bar says "Waiting to send", and the report is sent by itself later

#### Scenario: Edit a waiting report
- **WHEN** the user edits a waiting report and sends it again
- **THEN** only the edited report is sent

#### Scenario: Token expired
- **WHEN** the server answers 401
- **THEN** the bar offers "Sign in", and after signing in the same note and captures are sent

### Requirement: Usable on phones and with a keyboard
The bar and drawer SHALL fit in a 320 px wide viewport without horizontal scrolling. The drawer SHALL take focus when it opens and return it when it closes. Escape with focus in the drawer SHALL close it and keep the draft. Keys typed in the bar or drawer SHALL NOT reach the page.

#### Scenario: Small phone
- **WHEN** the drawer opens on a 320 px wide viewport
- **THEN** all controls are visible and usable without horizontal scrolling

#### Scenario: Escape
- **WHEN** a desktop user presses Escape in the drawer
- **THEN** it closes and the draft is kept

#### Scenario: Typing over a game
- **WHEN** the user types in the note on a page that listens for keys
- **THEN** the page doesn't react
