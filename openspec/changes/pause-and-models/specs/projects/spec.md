# Spec Delta

## ADDED Requirements

### Requirement: Agent models
Each project SHALL have two model settings: one for agent steps before work starts and one for steps from In progress. Each SHALL be `sonnet` or `opus`, and any other value SHALL be rejected. New and existing projects SHALL start with `sonnet` before work and `opus` from In progress. Only admins MAY read or change them.

#### Scenario: Defaults
- **WHEN** a project is created, or existed before this setting
- **THEN** it uses `sonnet` before work starts and `opus` from In progress

#### Scenario: Admin changes a model
- **WHEN** an admin sets the model from In progress to `sonnet`
- **THEN** it is stored for that project only

#### Scenario: Haiku
- **WHEN** an admin sends `haiku` as either model
- **THEN** the server responds with 400 and the setting is unchanged

### Requirement: Settings are for admins
A project's public key, allowed origins, members, retention and models SHALL be sent only to instance admins. A member's project list and project details SHALL hold only what is needed to work with requests: id and name. The console SHALL show members no Settings tab, page or link, and no public key.

#### Scenario: Member reads a project
- **WHEN** a member of "Shop" asks the server for its details or lists their projects
- **THEN** the answer has the project's id and name, and no public key, origins, members, retention or models

#### Scenario: Member opens the settings address
- **WHEN** a member opens a project's settings address directly
- **THEN** the console shows the project's requests instead

#### Scenario: Admin
- **WHEN** an admin opens Project settings
- **THEN** all settings are shown and can be changed as before
