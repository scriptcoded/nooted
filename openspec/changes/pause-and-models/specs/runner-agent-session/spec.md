# Spec Delta

## MODIFIED Requirements

### Requirement: Headless sessions
The runner SHALL run the agent as headless Claude Code in the request's worktree, using one session per request that is created on the first turn and resumed on every later turn, with the model for the turn's phase (see Model per phase), a per-turn time limit and the remaining cost allowance. Turn results (session id, outcome, cost) SHALL be recorded.

#### Scenario: Resumed turn
- **WHEN** a member comments after the agent's first reply
- **THEN** the next turn resumes the same session and its context includes the earlier discussion

#### Scenario: Turn timeout
- **WHEN** a turn exceeds its time limit
- **THEN** the process is killed and the request needs attention

### Requirement: Phase permissions
In triage and discussion before go-ahead the agent SHALL be limited to reading files and the session tools. During implementation it SHALL additionally be able to edit files, run the repo's ordinary development commands in the worktree and hand work to subagents, with commands that push, merge, release or call hosting CLIs denied. Subagents SHALL be under the same denials.

#### Scenario: Edit before go-ahead
- **WHEN** the agent tries to write a file during triage
- **THEN** the attempt is refused

#### Scenario: Push attempt
- **WHEN** the implementing agent runs `git push`
- **THEN** it is denied

#### Scenario: Push from a subagent
- **WHEN** a subagent of the implementing agent runs `git push`
- **THEN** it is denied

#### Scenario: Delegation before go-ahead
- **WHEN** the agent tries to start a subagent during triage
- **THEN** it can't

## ADDED Requirements

### Requirement: Model per phase
Triage and discussion turns SHALL use the project's model for before work starts, and implementation turns, review rounds included, its model from In progress. The runner SHALL use the values Nooted last sent, so a change applies from the next turn, never during one. A `model` in the repo's settings or the runner config SHALL then be ignored and logged once.

#### Scenario: From discussion to work
- **WHEN** a project has the defaults and a member sets a discussed request to In progress
- **THEN** the discussion ran on Sonnet and the implementation turn resumes the same session on Opus

#### Scenario: Repo names a model
- **WHEN** `.nooted/runner.yml` sets `model: sonnet` and the project's model from In progress is `opus`
- **THEN** implementation runs on Opus and the runner logs that the file's model is not used

#### Scenario: Nooted sends no models
- **WHEN** the server is older and sends none
- **THEN** the runner uses the `model` from the repo or config, else Sonnet before work and Opus from In progress

### Requirement: Never Haiku
No request of an agent session SHALL go to a Haiku model. The runner SHALL NOT pass a Haiku model, subagents SHALL all run on Sonnet whatever their definitions say, and Claude Code's own background calls SHALL be directed to Sonnet. These settings SHALL take precedence over the user's and the repo's Claude settings.

#### Scenario: Repo asks for Haiku
- **WHEN** a configured `model` or a subagent definition in the repo names Haiku
- **THEN** no request of the session goes to a Haiku model

#### Scenario: Delegated work
- **WHEN** an implementing agent on Opus starts a subagent
- **THEN** the subagent runs on Sonnet
