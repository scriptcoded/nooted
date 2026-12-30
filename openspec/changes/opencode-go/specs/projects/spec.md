# Spec Delta

## ADDED Requirements

### Requirement: Agent provider
Each project SHALL have a provider, Claude or OpenCode Go, and for Go a model before work starts and one from In progress, from the list of Go models. New and existing projects SHALL start on Go with DeepSeek V4.1 Flash for both. Only admins MAY read or change them.

#### Scenario: Defaults
- **WHEN** a project is created, or existed before this setting
- **THEN** it is on OpenCode Go with DeepSeek V4.1 Flash

#### Scenario: Unknown model
- **WHEN** an admin sends a Go model that is not in the list
- **THEN** the server responds with 400 and the setting is unchanged
