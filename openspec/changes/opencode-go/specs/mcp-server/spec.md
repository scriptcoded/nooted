# Spec Delta

## ADDED Requirements

### Requirement: Provider in the change feed
The structured result of `list_changes` SHALL name the project's provider, its Go models and the unfinished requests that continue with Claude. `sync_usage` SHALL accept the state of the runner's Go key with Go's usage and store it with the project.

#### Scenario: A request continues with Claude
- **WHEN** an admin has chosen that for a request
- **THEN** the next `list_changes` names it, whether or not it had other activity
