# Proposal

## Why

While taking a screenshot only whole elements can be marked. That says nothing inside a canvas app, where the page is one element, and little about a gap, a corner or a group of things. Dragging should mark the area meant.

## What Changes

- While taking a screenshot, dragging marks an area on any page. A click or tap still marks an element.
- On touch screens one finger marks and two fingers scroll. Today one finger scrolls while marking.
- An area stays on what it was drawn over while the page scrolls, and has a button that removes it. At most 10 per screenshot.
- Iframes can be marked and drawn over. Pages that handle touch themselves don't get the gestures while marking.
- Without dragging: a **Mark an area** button sets two opposite corners by taps, or with the arrow keys and Enter.
- Areas are sent with the screenshot and checked by the server. The console, the report drawer and the images agents get draw them, numbered. The digest says where each one is and in which element.
- Stored reports and reports without areas are unchanged.

Not in this change: areas in recordings; reading canvas pixels (a screenshot holds what the page's recording holds); resizing or moving a finished area; freehand shapes, arrows or text on an area; scrolling at the screen's edge during a drag; cropped images of an area; listing every element inside an area.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sdk-captures`: drag marks areas, touch gestures, removal, the way without dragging, and cancelling.
- `report-ingestion`: a capture can carry areas.
- `capture-rendering`: a still draws areas.
- `mcp-server`: the digest describes areas.
- `feedback-detail`: the console draws and lists areas.

`quiet-ui` also modifies `sdk-captures`, so archive it before this change.

## Impact

- `packages/shared`: `Area` and `Capture.areas`, limits.
- `packages/sdk`: marking, capture session, highlights, capture bar, capture previews, playground, e2e tests.
- `apps/server`: capture summaries, still rendering, digest. No migration.
- `apps/web`: capture player, large view.
- No new dependencies or permissions.
- A server from before this change rejects a report that has areas, and shows a stored one without its captures (see design).
