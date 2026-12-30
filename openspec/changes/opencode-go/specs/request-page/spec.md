# Spec Delta

## ADDED Requirements

### Requirement: Continue with Claude on the request page
The request page SHALL offer admins "Continue with Claude" in the "…" menu of a New or In progress request of a project on Go while the runner has a key, and SHALL say afterwards that the request continues with Claude.

#### Scenario: Pressed
- **WHEN** an admin presses it
- **THEN** the thread gets the comment "Continue with Claude." and the menu item is replaced by a note
