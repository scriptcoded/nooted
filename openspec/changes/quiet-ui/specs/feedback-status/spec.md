## ADDED Requirements

### Requirement: Status changes are recorded
Every change of a request's status SHALL be recorded with the old and new status, who made it, whether that was a person or an agent, and when. An approval SHALL also record whether the request had a working preview. Setting the status it already has SHALL record nothing.

#### Scenario: Approval withdrawn
- **WHEN** an agent comments on an approved request
- **THEN** a change from Approved to In progress by that agent is recorded

#### Scenario: Approved without a preview
- **WHEN** a person approves while the preview isn't ready
- **THEN** the recorded approval says that no preview was working
