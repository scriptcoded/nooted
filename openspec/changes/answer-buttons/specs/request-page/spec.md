# Spec Delta

## ADDED Requirements

### Requirement: Answer buttons
When the latest comment on a request is an agent's and carries suggested answers, the status box SHALL show the comment's text with one button per answer below it, in the agent's order, above the text field. They SHALL be shown only while the request is New or In progress and the box says that an answer or review is awaited, that work can be started, or that no agent has reported anything.

#### Scenario: Question before the work
- **WHEN** a New request waits for a reply to a question with two answers
- **THEN** the box shows the question, both answers as buttons, the text field and Start work

#### Scenario: Question during a review
- **WHEN** an In progress request waits for a person and the agent's latest comment has answers
- **THEN** the buttons are shown, and Open preview and Approve work as before

#### Scenario: Agent without the runner
- **WHEN** an agent that reports no activity posts a question with answers
- **THEN** the question and its buttons are shown

#### Scenario: Agent working or runner silent
- **WHEN** the agent is working, the runner isn't responding, or the request needs attention
- **THEN** no answer buttons are shown

#### Scenario: Someone else replied
- **WHEN** another member replies while the page is open
- **THEN** the buttons disappear when the page next refreshes

#### Scenario: New comment without answers
- **WHEN** the agent posts another comment without answers
- **THEN** no answer buttons are shown

### Requirement: An answer is selected, then sent
Pressing an answer SHALL select it and send nothing. At most one SHALL be selected; pressing another SHALL move the selection, and pressing the selected one SHALL clear it. Every action that sends the text field SHALL send the selected answer, followed by the field's text after an empty line when there is any, as one comment. The selection SHALL be cleared after sending, and when the answers disappear.

#### Scenario: Select only
- **WHEN** a member presses "Move the deck" and nothing else
- **THEN** the button is shown as selected and nothing is posted

#### Scenario: Answer and start
- **WHEN** "Move the deck" is selected on a New request and the member presses Start work
- **THEN** the comment "Move the deck" is posted first and the work then starts

#### Scenario: Answer without starting
- **WHEN** an answer is selected on a New request and the member chooses "Send but don't start work"
- **THEN** the answer is posted and the request is still New

#### Scenario: Answer during a review
- **WHEN** an answer is selected on an In progress request with an empty text field
- **THEN** Comment can be pressed and posts the answer

#### Scenario: Answer with more to say
- **WHEN** "Move the deck" is selected, "Also bigger cards" is in the field, and the member sends
- **THEN** one comment is posted with "Move the deck", an empty line and "Also bigger cards"

#### Scenario: Change of mind
- **WHEN** a member selects one answer, then another, then presses the second again
- **THEN** no answer is selected and nothing is posted

#### Scenario: Sending fails
- **WHEN** the server can't be reached
- **THEN** the box shows an error, and the selection and text are kept

#### Scenario: Question replaced
- **WHEN** an answer is selected and the agent posts a new comment, or someone else replies
- **THEN** the selection is gone and is not sent with a later comment

### Requirement: Answer buttons are easy to use
Answer buttons SHALL follow the sizes in "Sizes follow the pointer", wrap instead of scrolling or cutting off their text, work with the keyboard, and be announced as a group of answers to the agent. The selected one SHALL be marked by more than colour and announced as selected. None SHALL look like the box's main action.

#### Scenario: Phone
- **WHEN** four answers of 60 characters are shown at 390 px width on a touch screen
- **THEN** every button is at least 44 px high, all text is readable and the page doesn't scroll sideways

#### Scenario: Keyboard
- **WHEN** a person tabs to an answer and presses Space or Enter
- **THEN** it is selected, nothing is sent, and focus stays on it
