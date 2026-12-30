# Spec Delta

## ADDED Requirements

### Requirement: Go limits
A step on Go SHALL wait while Go's 5-hour, weekly or monthly usage is at 90% or more, or Go says it is rate-limited, until that window resets. Claude's limits SHALL NOT hold a Go step, and Go's SHALL NOT hold a Claude step. The Agent page SHALL show all three.

#### Scenario: Weekly at 91%
- **WHEN** Go reports 91% of the week used
- **THEN** a new Go step waits until the weekly reset, and a Claude step does not

#### Scenario: Usage can't be read
- **WHEN** OpenCode doesn't answer and no figures are known
- **THEN** nothing waits for Go's limits
