# Spec Delta

## ADDED Requirements

### Requirement: Pause in the sidebar
The sidebar SHALL give admins a button that pauses or resumes agent work. While paused, every user SHALL see in the console that agent work is paused and by whom, in words with an icon, including on narrow screens without opening the list.

#### Scenario: Admin
- **WHEN** an admin presses "Pause agent work"
- **THEN** the sidebar says "Agent work is paused" with the admin's name, and the button reads "Resume agent work"

#### Scenario: Member
- **WHEN** a member views a request while work is paused
- **THEN** they see that it is paused and by whom, and no button

#### Scenario: Held request
- **WHEN** a request is held because of the pause
- **THEN** its status says it is paused and continues when an admin resumes, with no time
