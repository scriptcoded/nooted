# Spec Delta

## MODIFIED Requirements

### Requirement: Marking elements
While pointing, tapping or clicking an element on the page SHALL toggle a visible selection on it instead of activating it, and the bar SHALL show how much is marked. On devices with a mouse, the element under the pointer SHALL be outlined before clicking. The page SHALL stay scrollable: by wheel, keys and scrollbar as usual, and on a touch screen with two fingers.

#### Scenario: Mark a button
- **WHEN** the user taps the page's "Add to cart" button while pointing
- **THEN** the button is shown as selected, the bar says "1 marked", and the app's click handler does not run

#### Scenario: Unmark
- **WHEN** the user taps a selected element again
- **THEN** it is no longer selected

#### Scenario: Scroll while pointing
- **WHEN** the user scrolls the page while pointing
- **THEN** the page scrolls and existing selections and areas stay on what they were put on

#### Scenario: Mark an iframe
- **WHEN** the user clicks inside an iframe of another origin while pointing
- **THEN** the iframe element is selected and nothing inside it reacts

### Requirement: Point capture
Done in the pointing bar SHALL add a capture holding a full snapshot of the page at that moment, a description of each selected element and each marked area. Done with nothing selected or marked SHALL add a capture of the page without either.

#### Scenario: Two elements
- **WHEN** the user selects two elements and taps Done
- **THEN** a capture is added with one full snapshot and two element descriptions

#### Scenario: Element and area
- **WHEN** the user selects one element, drags one area and taps Done
- **THEN** a capture is added with one element description and one area

#### Scenario: Whole page
- **WHEN** the user taps Done without selecting or marking anything
- **THEN** a capture of the page is added with no element descriptions and no areas

### Requirement: Cancelling a capture
Cancel in either bar, or Escape, SHALL end the capture without adding anything and bring back what was there before it: the open drawer, or only the bar. While corners of an area are being set, Escape SHALL only leave that and keep what is marked.

#### Scenario: Cancel pointing
- **WHEN** the user has marked two elements and taps Cancel
- **THEN** the drawer is back, no capture is added, and the page is no longer intercepted

#### Scenario: Escape while recording
- **WHEN** the user presses Escape while recording
- **THEN** recording stops, nothing is added and the drawer or bar is back

#### Scenario: Started from the closed bar
- **WHEN** the user started recording from the closed bar and presses Escape
- **THEN** recording stops, nothing is added and only the bar is shown

#### Scenario: Escape while setting corners
- **WHEN** the user has one area, presses "Mark an area" and then Escape
- **THEN** pointing goes on with that one area

## ADDED Requirements

### Requirement: Marking areas by dragging
While pointing, dragging with the primary button, one finger or a pen SHALL draw a rectangle and mark it as an area on release. Movement of less than 5 px with a mouse, or 10 px with a finger or pen, SHALL count as a click. An area's sides SHALL be at least 8 px. A drag SHALL NOT select an element, select text or act on the page.

#### Scenario: Drag on a canvas
- **WHEN** the user drags across part of a canvas
- **THEN** that rectangle is marked as an area, the canvas itself is not selected, and the app does not react

#### Scenario: Unsteady tap
- **WHEN** a finger moves 6 px between touching and lifting
- **THEN** the element under it is selected and no area is added

#### Scenario: Flat drag
- **WHEN** the user drags 200 px sideways without moving up or down
- **THEN** an area 200 px wide and 8 px high is marked

#### Scenario: Back to the start
- **WHEN** the user drags and releases within the click distance of where the drag began
- **THEN** no area is added and no element is selected

#### Scenario: Drag over an iframe
- **WHEN** the user drags inside an iframe
- **THEN** an area is marked there

### Requirement: Touch gestures while marking
On a touch screen, one finger SHALL mark and two fingers SHALL scroll or zoom the page, whatever the page's own touch handling is. A second finger SHALL end a drag in progress without marking anything. While nothing is marked, the bar SHALL say that two fingers scroll. After pointing ends, touch SHALL work as before.

#### Scenario: One finger on a long page
- **WHEN** the user moves one finger up a scrollable page while pointing
- **THEN** an area is drawn and the page does not scroll

#### Scenario: Two fingers
- **WHEN** the user moves two fingers up the page
- **THEN** the page scrolls and nothing is marked

#### Scenario: Page that handles touch
- **WHEN** the user drags on a canvas that turns its camera on touch and disables browser gestures
- **THEN** an area is marked and the camera does not move

#### Scenario: After Done
- **WHEN** the user taps Done
- **THEN** one finger scrolls and the page's own gestures work again

### Requirement: Areas stay in place
An area SHALL stay on the smallest element that holds it whole, and move with that element when the page or a part of it scrolls. An area in no such element SHALL stay at its place in the page. The capture SHALL give the area in page coordinates as they are at Done. An area whose element left the page SHALL be left out, with a notice.

#### Scenario: Page scroll
- **WHEN** the user drags an area and then scrolls 500 px down
- **THEN** the area has moved up with the content, and its page coordinates are unchanged

#### Scenario: Scrolling panel
- **WHEN** the area is inside one card of a list that scrolls on its own, and the list is scrolled
- **THEN** the area moves with that card

#### Scenario: Fixed canvas
- **WHEN** the area is on a canvas fixed to the screen and the page scrolls
- **THEN** the area stays over the same part of the canvas

### Requirement: Removing and limiting areas
Each marked area SHALL be shown numbered, with a button named "Remove area N" that removes it, at least 44 px on touch and usable by keyboard. The remaining areas SHALL be numbered from 1. A screenshot SHALL hold at most 10 areas. At the limit a drag SHALL mark nothing and the bar SHALL say why.

#### Scenario: Remove
- **WHEN** the user presses "Remove area 1" of two areas
- **THEN** one area remains, numbered 1, and no element is selected by the press

#### Scenario: Eleventh area
- **WHEN** 10 areas are marked and the user drags again
- **THEN** no area is added and the bar says that 10 areas is the most

### Requirement: Marking an area without dragging
The pointing bar SHALL have a "Mark an area" button. After it, two taps or clicks on the page SHALL set opposite corners of an area. A crosshair SHALL also set them by keyboard: arrow keys move it 10 px, with Shift 50 px, and Enter or Space sets a corner. The bar SHALL say which corner is next, and screen readers SHALL be told each corner and the area added.

#### Scenario: Two taps
- **WHEN** the user presses "Mark an area" and taps two points of the page
- **THEN** an area between them is marked, and the next tap selects an element again

#### Scenario: Keyboard only
- **WHEN** a keyboard user presses "Mark an area", then Enter, moves right and down with the arrows and presses Enter
- **THEN** an area of the moved size is marked, the page did not react to the keys, and focus is back on the button

### Requirement: Areas in capture previews
A capture's thumbnail and large view in the drawer SHALL draw its areas, numbered, and frame them together with the selected elements. Its description SHALL name the areas and SHALL NOT call a screenshot with areas the whole page.

#### Scenario: Area only
- **WHEN** a capture has one area and no elements
- **THEN** its row says "1 area", its title is "Screenshot of 1 area" and the thumbnail shows the area
