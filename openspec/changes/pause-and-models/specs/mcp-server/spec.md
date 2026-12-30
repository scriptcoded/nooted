# Spec Delta

## ADDED Requirements

### Requirement: Agent settings in the change feed
Every `list_changes` result, also one with no entries, SHALL include in its structured output the project's current agent settings: whether agent work is paused, and the models for before work starts and from In progress. No tool SHALL change them.

#### Scenario: Poll while paused
- **WHEN** a runner calls `list_changes` while agent work is paused and nothing else happened
- **THEN** the result has no entries, says that work is paused and names the project's two models

#### Scenario: Setting changes
- **WHEN** an admin changes a project's model
- **THEN** the next `list_changes` result for that project has the new value, without any request appearing as changed
