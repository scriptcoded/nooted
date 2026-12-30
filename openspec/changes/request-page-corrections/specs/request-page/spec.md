# Spec Delta

## ADDED Requirements

### Requirement: The box shows the question, never an excerpt
When an answer is awaited the status box SHALL show the agent's question and options in full and no part of the reply. With a reply but no question on a New request it SHALL say "Your turn: start work, or comment" and the agent's plan line, or "The agent replied" without one. The reply SHALL be in the thread in full. A question that is no longer in the box SHALL be shown with its message.

#### Scenario: Old reply
- **WHEN** an agent's comment has no fields
- **THEN** the box says that the agent replied, and shows none of the text

### Requirement: Options are a list to choose from
Options SHALL be radio buttons in the agent's order, followed by "Answer in your own words…", which opens the text field. Choosing SHALL send nothing.

#### Scenario: Choose, then start
- **WHEN** a person chooses an option and presses Start work
- **THEN** the option's label is posted as their comment and the work starts

### Requirement: Title
The heading and the sidebar SHALL show the agent's title, and the request's first sentence until there is one.

#### Scenario: Title arrives
- **WHEN** the agent posts a title
- **THEN** the heading and the sidebar row show it

### Requirement: Messages
Each message SHALL start with a picture or initial (agents a square mark) and a name, with the text under the name. An agent's message SHALL name the agent, never "Nooted runner". Replies and comments SHALL be shown formatted, without interpreting raw HTML, loading pictures from addresses, or linking to anything but http, https and mailto. Older messages over 12 lines SHALL be cut with "Show all".

#### Scenario: Hostile text
- **WHEN** a comment holds a script tag, an image with an error handler and a `javascript:` link
- **THEN** they are shown as text or plain words, and nothing runs

### Requirement: Fixed sidebar
The sidebar SHALL be as high as the window, stay in place while the page scrolls, and scroll by itself.

#### Scenario: Long page
- **WHEN** the page is scrolled to the bottom
- **THEN** the sidebar is still in view

### Requirement: Status is not a menu
The status SHALL be shown as text. The "…" menu SHALL offer what the status allows of Withdraw approval, Mark as done, Dismiss request and Reopen; a Done request SHALL NOT be dismissable. A dismissed request SHALL have a Reopen button.

#### Scenario: Withdraw an approval
- **WHEN** a person chooses Withdraw approval
- **THEN** the request is In progress and the thread records it

### Requirement: Attaching pictures
Wherever one can write, the box SHALL have a + button at the lower left that attaches pictures, shows them with a way to remove each, and sends them with whatever sends the comment.

#### Scenario: Only a picture
- **WHEN** a person attaches a picture and presses Comment without text
- **THEN** a comment with the picture is posted
