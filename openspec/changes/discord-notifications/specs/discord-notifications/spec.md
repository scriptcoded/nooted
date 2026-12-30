## Purpose

Tells people by Discord direct message that a request needs them, without repeating itself and without putting the request's content into Discord.

## ADDED Requirements

### Requirement: Agent question
The requester SHALL get a message when a New request waits for a person, the agent has commented since any person last commented or changed its status, and the runner's report of this is fresh.

#### Scenario: Question
- **WHEN** the agent comments on a New request and the runner reports that it is waiting
- **THEN** the requester gets one message that the agent has a question

#### Scenario: Still working
- **WHEN** the agent comments in the middle of a turn
- **THEN** no message is sent while the activity is a working state

### Requirement: Ready to try
The requester and every person who has commented SHALL get a message when an In progress request waits for a person and the agent has commented since a person last commented or changed its status. With a preview link, the preview SHALL first be reported ready or of unknown state. Without one, the message SHALL say ready for review.

#### Scenario: Ready
- **WHEN** the agent finishes a round and the preview is ready
- **THEN** the requester and each commenter get one message

#### Scenario: Preview connecting or down
- **WHEN** the preview is connecting or unreachable
- **THEN** no ready message is sent; a connecting preview that becomes ready sends it then

#### Scenario: Just pressed Start work
- **WHEN** a person presses Start work and the runner has not yet reported that it works
- **THEN** no ready message is sent

#### Scenario: Next round
- **WHEN** a person comments again and the agent finishes another round
- **THEN** one new message is sent

### Requirement: Needs attention
Admins SHALL get a message when a request that is not finished is freshly reported as needing attention and the agent has commented since a person last commented or changed its status. The message SHALL NOT repeat the reported detail.

#### Scenario: Release failed
- **WHEN** the runner reports that a request needs attention
- **THEN** each connected admin gets one message with its link

#### Scenario: Runner restarts
- **WHEN** the runner restarts and reports the same attention again
- **THEN** no second message is sent

### Requirement: Live on dev
The requester SHALL get one message when a merged change first goes live on dev, as `deployment-status` defines it (see "First time live" there). A request that is reopened and merged again counts as a new change.

#### Scenario: Deployed
- **WHEN** a merged change is first recorded as live on dev, and checked again later
- **THEN** the requester gets one message

#### Scenario: Project without dev
- **WHEN** a change is first seen on dev and production at once, or the project has no dev environment
- **THEN** no such message is sent

### Requirement: Paused by a limit
Admins SHALL get one message when a usage limit starts holding agent work (see `usage-limits`): one for each time the limit is reached, however many requests are held. A pause that a person started (see `pause-and-models`) SHALL send nothing.

#### Scenario: Limit reached
- **WHEN** a limit holds three requests and the hold is reported repeatedly
- **THEN** each connected admin gets one message

#### Scenario: Pause button
- **WHEN** an admin presses pause
- **THEN** no message is sent

### Requirement: Who is sent to
Messages SHALL go only to people with a working connection and messages on, who can see the project at the time of sending, and only for events after they connected or turned messages on.

#### Scenario: Removed from project
- **WHEN** a commenter is no longer a member
- **THEN** they get nothing about its requests

#### Scenario: Connecting later
- **WHEN** a person connects while three requests already wait for them
- **THEN** only the test message is sent

### Requirement: Wait and recheck
A message about a request SHALL wait at least 1 minute, and at least 5 minutes after the recipient's own latest comment on it. Before sending, Nooted SHALL check that it is still true and drop it otherwise. A dropped event SHALL be sendable if it becomes true again.

#### Scenario: Own quick exchange
- **WHEN** a person answers the agent within a minute, several times in a row
- **THEN** they get no message during the exchange

#### Scenario: Left mid-exchange
- **WHEN** the agent's latest question is still unanswered 5 minutes after the person's last comment
- **THEN** one message is sent

#### Scenario: Someone else acted
- **WHEN** another person replies or approves before a waiting message is sent
- **THEN** it is not sent

### Requirement: Grouped
Messages due for the same person at the same time SHALL be sent as one, listing at most 5 and counting the rest.

#### Scenario: Several requests
- **WHEN** three requests become ready within the same wait
- **THEN** the person gets one message with three lines

### Requirement: At most once
One person SHALL get at most one question, ready or attention message for a request between two actions by people on it. Restarting the server or the runner SHALL NOT repeat a message. A send interrupted by a server stop SHALL NOT be repeated.

#### Scenario: Restart
- **WHEN** the server and runner restart while requests wait for review
- **THEN** already sent messages are not sent again, and waiting ones are sent once

#### Scenario: Stopped mid-send
- **WHEN** the server stops after handing a message to Discord and before recording the answer
- **THEN** it is not sent again

### Requirement: Retries
On a rate limit Nooted SHALL wait as long as Discord says. Other temporary failures SHALL be retried with growing pauses for at most 1 hour. An unreachable person or a rejected bot token SHALL NOT be retried at once. Sending SHALL never delay or fail a request to Nooted.

#### Scenario: Rate limited
- **WHEN** Discord answers 429 with 3 seconds
- **THEN** the message is sent after at least 3 seconds

#### Scenario: Discord down
- **WHEN** Discord cannot be reached for two hours
- **THEN** comments and status changes work normally, and the old message is given up

### Requirement: Message content
A message SHALL hold, per event, what happened in words, the request's title cut to 80 characters, the project's name and a link to the request, and once a link to turn messages off. It SHALL NOT hold comment text, names, page or preview addresses. Text from people SHALL NOT be able to mention anyone, format the message or add a link, and links SHALL NOT be previewed.

#### Scenario: Title with a mention and a link
- **WHEN** a note begins "@everyone see https://example.com"
- **THEN** the message notifies nobody else and shows no working link from the note

#### Scenario: Secret in a comment
- **WHEN** the agent's question quotes a configuration value
- **THEN** the message does not contain it
