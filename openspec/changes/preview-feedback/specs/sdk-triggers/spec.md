# Spec Delta

## MODIFIED Requirements

### Requirement: Floating button
While Nooted is enabled, the SDK SHALL show a small floating button unless the app passed `button: false` to `init`; in a preview opened from Nooted (see `preview-feedback`) the button SHALL be shown whatever the app passed. Tapping it SHALL trigger a report. The button SHALL be draggable by touch or mouse, stay within the viewport, and keep its position across page loads on the same device.

#### Scenario: Tap button
- **WHEN** the user taps the floating button
- **THEN** the report window opens

#### Scenario: Drag button
- **WHEN** the user drags the button to the left edge and reloads the page
- **THEN** the button appears at the left edge again

#### Scenario: Button in a preview
- **WHEN** a preview is opened from Nooted on a page whose app passed `button: false`
- **THEN** the floating button is still shown

#### Scenario: Hidden button
- **WHEN** the app calls `nooted.init({ button: false })`
- **THEN** no floating button is shown and the other triggers still work
