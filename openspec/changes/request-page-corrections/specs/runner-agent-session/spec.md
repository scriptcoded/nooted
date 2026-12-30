# Spec Delta

## ADDED Requirements

### Requirement: Fields of the comment tool
The session's `comment` tool SHALL take a reply and the optional title, summary, question and options, with the server's limits, and send them with the agent "Claude Code" and the turn's model. The instructions SHALL say what goes in which field and that the reply does not repeat the question.

#### Scenario: A question during triage
- **WHEN** the agent asks a question with two options
- **THEN** Nooted receives the reply, the question and the options separately
