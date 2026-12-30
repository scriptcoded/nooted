# Spec Delta

## MODIFIED Requirements

### Requirement: Capture display
Each capture of a report SHALL be listed, under that report's note, with its number, a thumbnail of its final frame, its page URL and capture time. A point capture's thumbnail SHALL be framed around its selected elements and areas, which are highlighted. Each element SHALL be described by name, role, text excerpt and selector, and each area by number, size and holding element. A recording SHALL show its duration.

#### Scenario: Point capture
- **WHEN** an item has a capture with one selected "Add to cart" button
- **THEN** the capture shows a thumbnail around that button with it highlighted, and lists "Add to cart" with its role and selector

#### Scenario: Whole page
- **WHEN** a point capture has no selected elements and no areas
- **THEN** it shows a thumbnail of the page and says "Whole page"

#### Scenario: Area capture
- **WHEN** an item has a capture with one area on a canvas
- **THEN** the thumbnail is framed around the area, and the list shows "Area 1" with its size and the canvas's selector

### Requirement: Large view and playback
Activating a capture SHALL open a large view of its final frame with the selected elements and areas highlighted, areas numbered and dashed. A recording SHALL be playable there from its start.

#### Scenario: Play a recording
- **WHEN** a member opens a recording capture and presses Play
- **THEN** the recording plays from its start and ends on its final frame

#### Scenario: Zoom to areas
- **WHEN** a member opens a screenshot that has only areas
- **THEN** the view is zoomed to them and offers "Show whole page"
