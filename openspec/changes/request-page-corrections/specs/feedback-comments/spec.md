# Spec Delta

## ADDED Requirements

### Requirement: Reply fields
An agent comment SHALL be able to carry, apart from its reply, a title for the request, one question, 2 to 4 options for that question (a label, an optional note, at most one marked recommended) and one line on what the agent plans or did. A comment with a field over its limit, options without a question, equal labels or two recommendations SHALL be rejected as a whole. Comments by people SHALL carry none.

#### Scenario: Reply with a question
- **WHEN** an agent posts a reply with a title, a question and two options
- **THEN** the thread returns them as separate fields and the request returns the title

#### Scenario: Invalid options
- **WHEN** an agent posts options without a question, or one option
- **THEN** nothing is posted

#### Scenario: Older answers
- **WHEN** a comment has suggested answers from before the fields existed, or from an agent that still sends them
- **THEN** they are returned as options

### Requirement: Agent and model of a message
An agent comment SHALL store the agent and model it was sent with, and keep them.

#### Scenario: Stored with the message
- **WHEN** the runner posts a comment during a turn on Opus
- **THEN** the comment has the agent "Claude Code" and that model

### Requirement: Pictures on a person's comment
A member of a project SHALL be able to attach up to 4 PNG, JPEG or WebP pictures of at most 2 MB each to a comment. The type SHALL be read from the file's bytes. A comment SHALL take only unused uploads that the same person made for the same request.

#### Scenario: Comment with a picture
- **WHEN** a member uploads a PNG and posts a comment with it
- **THEN** the thread shows the comment with the picture

#### Scenario: Not a picture, or too large
- **WHEN** a member uploads an SVG, an HTML file named .png, or 3 MB
- **THEN** the upload is refused and nothing is stored

#### Scenario: Somebody else's upload
- **WHEN** a comment names an upload of another person, of an agent or of another request
- **THEN** the comment is refused
