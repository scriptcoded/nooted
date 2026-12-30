# Spec Delta

## Purpose

Lets people who don't program follow and steer a change request, while developers can still reach the technical facts in the same thread.

## ADDED Requirements

### Requirement: Messages are written for a reader who doesn't program
The runner's agent SHALL be instructed to write its reply, title, summary, question and options in everyday words about what the person sees and does, without file names, code, commands or programming terms, and to put such facts in `details`. It SHALL answer in the language the person writes in.

#### Scenario: Finished change
- **WHEN** the agent reports a finished change
- **THEN** its instructions call for a reply saying what is different on the page, with files and tests in `details`

#### Scenario: Other agents
- **WHEN** a connected agent lists the tools
- **THEN** the description of `add_comment` states the same rule

### Requirement: The person is asked only what they can judge
The runner's agent SHALL be instructed to ask about what the person will see or how it will behave, to decide purely technical matters itself, and to note such a decision in `details`.

#### Scenario: Technical choice
- **WHEN** a change can be built in two ways that look and behave the same
- **THEN** the instructions tell the agent to choose one without asking, and to record the choice in `details`

### Requirement: Technical details of a message
A comment from an agent SHALL be able to carry `details` in Markdown, up to 8000 characters, apart from its body. A comment from a person SHALL NOT carry them.

#### Scenario: Agent sends details
- **WHEN** an agent posts a comment with a body and `details`
- **THEN** both are stored and returned apart from each other

#### Scenario: Too long
- **WHEN** `details` is over 8000 characters
- **THEN** the comment is rejected with a message saying the limit

#### Scenario: Agent reads the thread
- **WHEN** an agent reads a request whose comments have `details`
- **THEN** the thread it gets includes them, marked as technical details and as data

### Requirement: Technical details are closed by default
The request page SHALL show a comment's `details` under a closed "Technical details" control below the message and its question. A comment without `details` SHALL have no control. Picture references in `details` SHALL open the same pictures as in the body.

#### Scenario: Opening
- **WHEN** a person activates "Technical details", with a pointer or the keyboard
- **THEN** that comment's details are shown, and activating it again hides them

### Requirement: Always show technical details
A person SHALL be able to turn "Always show technical details" on and off from the account menu. The choice SHALL be kept in that browser, and SHALL be off until chosen.

#### Scenario: Turned on
- **WHEN** a person turns it on and reloads a request page
- **THEN** every comment's details are open

### Requirement: Runner messages are plain
A comment the runner writes itself SHALL say in everyday words what happened and what the person can do. Commit hashes, branch names, git messages, file names and command output SHALL be in `details`. A screenshot that may not show the change SHALL still be said in the body.

#### Scenario: Release stopped by tests
- **WHEN** a release stops because the tests fail
- **THEN** the body says the automatic checks failed and nothing was published, and the output is in `details`

#### Scenario: Doubtful screenshot
- **WHEN** an attached screenshot shows a sign-in page instead of the change
- **THEN** the body says that the picture may not show the change

### Requirement: Status texts are plain
The fixed status, activity and attention texts SHALL NOT use programming or version control terms such as merge, push, commit, branch, manifest or worktree.

#### Scenario: Release could not be sent
- **WHEN** a release fails because the remote rejects the push
- **THEN** the status says the change could not be published
