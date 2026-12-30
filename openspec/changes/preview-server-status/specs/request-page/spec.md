# Spec Delta

## ADDED Requirements

### Requirement: Preview open while the agent works
The request page SHALL offer Open preview whenever the preview is Running, or has a link with no state, and the request is New, In progress or Approved, also while the agent works. It SHALL NOT offer it in any other state.

#### Scenario: Implementing
- **WHEN** the agent is making a change and the preview is Running
- **THEN** Open preview can be pressed

#### Scenario: Crashed
- **WHEN** the preview is Crashed
- **THEN** there is no Open preview button

### Requirement: Preview state and restart
The request page SHALL show the preview state in words next to the title, with Restart preview when a restart can be asked for, and say it was asked for until the runner begins. A refusal SHALL show its reason. Admins SHALL get the last log lines of a crashed preview in a closed section. The page SHALL follow Starting and Restarting without a reload.

#### Scenario: Running but broken
- **WHEN** the preview is Running and the app misbehaves
- **THEN** Restart preview is available next to "Preview running"

#### Scenario: Pressed
- **WHEN** a member presses Restart preview
- **THEN** the page says a restart was asked for, then Restarting, then Running, and the thread is unchanged

#### Scenario: Keyboard and phone
- **WHEN** the button is used by keyboard or on a 390 px touch screen
- **THEN** it has a name, can be focused and is at least 44 px high on touch
