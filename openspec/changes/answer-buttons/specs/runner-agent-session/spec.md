# Spec Delta

## ADDED Requirements

### Requirement: Answers with a comment
The session's `comment` tool SHALL take an optional list of suggested answers with the limits in `feedback-comments`, and post them with the comment. A list outside the limits SHALL give the agent an error it can correct, and nothing SHALL be posted.

#### Scenario: Question with answers
- **WHEN** the agent calls `comment` with a question and three answers
- **THEN** the request's thread has one comment with the question and the three answers

#### Scenario: Too many answers
- **WHEN** the agent calls `comment` with five answers
- **THEN** the tool returns an error, nothing is posted, and the agent can call it again

### Requirement: When to offer answers
The instructions in every request turn SHALL tell the agent to offer answers when its comment asks a question with a few likely answers, to put the one it recommends first and say why in the text, and to word each so that it makes sense as the person's whole reply.

#### Scenario: Instructions
- **WHEN** a triage, discussion or implementation turn starts
- **THEN** its system prompt contains the instruction about answers
