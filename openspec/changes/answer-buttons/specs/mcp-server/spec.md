# Spec Delta

## MODIFIED Requirements

### Requirement: Comment tool
`add_comment` SHALL take an item id, a body, optionally up to 4 attachment ids from `upload_attachment` and optionally 2 to 4 suggested answers, and post an agent comment (see `feedback-comments`). It SHALL require the `feedback.collaborate` scope and follow the project scope. It SHALL return the comment id.

#### Scenario: Comment with screenshot
- **WHEN** an agent with `feedback.collaborate` uploads a PNG and calls `add_comment` with the body "See [img1]" and that attachment id
- **THEN** the comment appears in the console thread with the image

#### Scenario: Other project
- **WHEN** an agent comments on an item in a project its user can't see
- **THEN** the tool returns a not-found error and nothing is posted

#### Scenario: Comment with answers
- **WHEN** an agent calls `add_comment` with a question and the answers "Move the deck" and "Pile in front"
- **THEN** the comment is posted with those answers and its id is returned

#### Scenario: Invalid answers
- **WHEN** an agent calls `add_comment` with a single answer
- **THEN** the tool returns an error that says what is allowed, and nothing is posted

## ADDED Requirements

### Requirement: Answers in the digest
The digest SHALL list a comment's suggested answers with that comment, as data written by an agent, so that a short reply can be understood by an agent that didn't ask the question.

#### Scenario: Another agent reads the thread
- **WHEN** an agent comment offered "Move the deck" and "Pile in front", and a member replied "Pile in front"
- **THEN** the digest shows both answers with the agent's comment, followed by the member's reply
