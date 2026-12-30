# Spec Delta

## MODIFIED Requirements

### Requirement: Capture still
For a point capture, the still SHALL show the captured viewport at its captured size and scroll position, with each selected element outlined and each area outlined with a dashed line and its number. For a recording, the still SHALL show its last frame. Inputs SHALL appear as masked as they are in the stored recording. Each image SHALL be a JPEG no larger than 1568 pixels on its longest side.

#### Scenario: Selected button
- **WHEN** a point capture selected an "Add to cart" button
- **THEN** its still shows the page as captured with an outline around that button

#### Scenario: Masked input
- **WHEN** a capture's page had text typed into a field
- **THEN** the still shows the field's masked value, never the typed text

#### Scenario: Two areas
- **WHEN** a point capture has two areas
- **THEN** its still shows two dashed rectangles labelled "Area 1" and "Area 2" at those places
