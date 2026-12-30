# Tasks

## 1. Shared schema and server

- [ ] 1.1 `Area`, `Capture.areas` (optional) and `maxAreas`; recordings may have none; verify in `report.test.ts` with valid areas, 11 areas, zero and negative sizes, areas on a recording and a payload without `areas`
- [ ] 1.2 The capture summaries of the item detail include `areas`; verify in `routes.test.ts`, including a stored report without them
- [ ] 1.3 Stills draw areas dashed and numbered, and `RENDER_VERSION` goes up; verify in `page.test.ts` that outlines sit at `rect - scroll`, and look at one rendered still with two areas and one element
- [ ] 1.4 Digest lines for areas (element, percentages, outside the viewport, canvas and iframe warning), heading and image label for areas without elements; verify in `digest.test.ts`, including a `within` name containing Markdown and backticks

## 2. SDK: marking

- [ ] 2.1 Drag draws and marks areas with the thresholds, minimum size, click suppression, limit of 10 and anchoring; the capture carries `areas` only when there are some, with dropped ones in the notice; verify pure geometry in a unit test and the rest in `capture.spec.ts`: drag versus unsteady click, flat drag, drag back, page scroll, inner scroller, fixed canvas, the server accepting the capture
- [ ] 2.2 Highlights: dashed numbered areas with remove buttons outside the `aria-hidden` layer, dotted hover, count and limit text in the bar; verify in `capture.spec.ts` (remove, renumbering, eleventh drag, keyboard removal) and `sizes.spec.ts` (44 px on touch)
- [ ] 2.3 Touch: document stylesheet while pointing, swallowed touch events, second finger drops the draft, "Two fingers scroll"; verify in a new touch test using Chromium's touch events on a playground fixture with a canvas that has `touch-action: none` and its own handlers: one finger marks, two fingers scroll, gestures are back after Done and after Cancel
- [ ] 2.4 Covers over iframes; verify in `capture.spec.ts` with a cross-origin iframe in the playground: click marks it, drag marks an area, nothing inside reacts, an element lying over it is still marked, covers are gone afterwards

## 3. SDK: without dragging, and previews

- [ ] 3.1 "Mark an area" with two taps or the crosshair, its texts, announcements, focus and Escape; verify in `capture.spec.ts` with a pointer-only and a keyboard-only run, and that the page sees no arrow or Enter keys; check the capture bar at 320 px and on a side edge
- [ ] 3.2 Drawer rows, large view and thumbnails draw, frame and name areas; verify in `editor.spec.ts` with an area-only and a mixed capture on a scrolled page, and that `size.spec.ts` still passes

## 4. Console

- [ ] 4.1 `CapturePlayer` draws and frames areas, the large view lists them with copyable selector, titles name them and zoom is offered; verify in `console.spec.ts` with an area-only and a mixed capture, and look at the pictures in light and dark

## 5. Together

- [ ] 5.1 Run `pnpm typecheck`, all unit tests and the SDK's browser tests, including `mcp.spec.ts` extended so that `get_feedback` returns an area in text and image; all pass
- [ ] 5.2 The user tries it on a real iPhone and Android phone with the server they restarted: one finger marks, two fingers scroll the page and a scrolling panel, pinch zoom works, a long press does nothing odd; record any difference in `design.md`

## Workflow follow-up

- Archive `quiet-ui` before this change.
