## MODIFIED Requirements

### Requirement: Cancelling a capture
Cancel in either bar, or Escape, SHALL end the capture without adding anything and bring back what was there before it: the open drawer, or only the bar.

#### Scenario: Cancel pointing
- **WHEN** the user has marked two elements and taps Cancel
- **THEN** the drawer is back, no capture is added, and the page is no longer intercepted

#### Scenario: Escape while recording
- **WHEN** the user presses Escape while recording
- **THEN** recording stops, nothing is added and the drawer or bar is back

#### Scenario: Started from the closed bar
- **WHEN** the user started recording from the closed bar and presses Escape
- **THEN** recording stops, nothing is added and only the bar is shown
