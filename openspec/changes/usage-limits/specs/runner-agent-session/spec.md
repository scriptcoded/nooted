# Spec Delta

## ADDED Requirements

### Requirement: No money in the thread
What the runner writes on a request SHALL NOT contain amounts of money. When a request reaches its cost limit, the comment SHALL say that the agent has used what one request may use, and how to continue. The amounts SHALL be in the runner's log only.

#### Scenario: Limit reached before a turn
- **WHEN** a request that has reached its cost limit gets a new comment
- **THEN** the runner's comment says that the limit for one request is reached and how to raise it, without an amount, and the log has the amounts

#### Scenario: Limit reached during a turn
- **WHEN** a turn is stopped because it used what was left
- **THEN** neither the comment nor the activity text contains an amount
