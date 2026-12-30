# Spec Delta

## ADDED Requirements

### Requirement: Suggested answers
An agent comment SHALL be able to carry 2 to 4 suggested answers, in the order the agent gave them. Each SHALL be one line of 1 to 60 characters after trimming, and no two SHALL be the same. A comment with invalid answers SHALL be rejected as a whole. Reading the thread SHALL return each comment's answers. Comments by people SHALL NOT carry any.

#### Scenario: Question with answers
- **WHEN** an agent posts "Should I move the deck or put the pile in front?" with the answers "Move the deck" and "Pile in front"
- **THEN** the comment is returned with those two answers in that order

#### Scenario: Comment without answers
- **WHEN** a comment is posted without answers, or was posted before answers existed
- **THEN** it is returned without any and behaves as before

#### Scenario: Invalid answers
- **WHEN** an agent posts a comment with one answer, five answers, an empty answer, two equal answers, an answer of 61 characters or an answer with a line break
- **THEN** the comment is rejected and the thread is unchanged

#### Scenario: Person tries to send answers
- **WHEN** a member posts a comment through the console's API with a list of answers
- **THEN** the comment is stored without answers

### Requirement: Sending an answer is an ordinary comment
A sent answer SHALL be a plain comment by the person who sent it, whose body starts with the answer's text. It SHALL have no other effect than the same text typed by hand: it SHALL NOT change the request's status or approve it, whatever the text says.

#### Scenario: Answer that sounds like an approval
- **WHEN** an agent offers the answer "Approve and merge" and a member selects it and presses Comment
- **THEN** the thread has a comment "Approve and merge" by that member, and the request's status and approval are unchanged
