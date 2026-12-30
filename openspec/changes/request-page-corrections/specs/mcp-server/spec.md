# Spec Delta

## ADDED Requirements

### Requirement: Reply fields in add_comment
`add_comment` SHALL take the optional `title`, `question`, `options`, `summary`, `agent` and `model`, check them (see `feedback-comments`), and still accept `answers`. The digest SHALL list a comment's question and options as data written by an agent.

#### Scenario: Another agent reads the thread
- **WHEN** an agent asked a question with options and a member replied
- **THEN** the digest shows the question and options with the agent's comment, followed by the reply
