# Spec Delta

## ADDED Requirements

### Requirement: Wording for preview states
The shared status module SHALL word the preview as "Preview" followed by not started yet, starting, running, restarting, crashed or stopped. In review, a Crashed or Stopped preview SHALL make Restart preview the main action, with approval only as "Approve regardless". Where a restart can't be asked for, the earlier "Ask for a restart" comment SHALL be offered, except when the runner isn't responding.

#### Scenario: Crashed in review
- **WHEN** a request in review has a crashed preview that can be restarted
- **THEN** the title says it needs attention because the preview crashed, and the main action is Restart preview

#### Scenario: Restarting
- **WHEN** that preview is restarting
- **THEN** no spinner or action claims the agent is working, and the title says the preview is restarting

#### Scenario: Agent working
- **WHEN** the preview crashes while the agent is making the change
- **THEN** the title still says what the agent does
