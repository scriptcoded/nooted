# Design

## Context

See `proposal.md` for why. What shapes the approach:

- Marking (`capture/marking.ts`) listens on `window` in the capture phase, swallows page events and marks `composedPath()[0]` on `click`. Highlights sit in Nooted's shadow root and take no pointer events. Touch is left to the page, so one finger scrolls.
- Events inside an iframe never reach the parent window, so clicking an iframe today operates it.
- A capture is taken at Done: a full rrweb snapshot with page URL, viewport, scroll and `marks`. The server, console and drawer redraw it from the snapshot and put outlines on top (`rect - scroll`; the renderer follows `nodeId`).
- Capture uses `recordCanvas: false`, so a canvas is blank in every replay. Cross-origin iframes are blank too.
- `Capture` is a `z.strictObject`. A stored report that fails to parse is shown as one from an older SDK, without captures.
- The runtime is served by the Nooted server with `no-cache`, so SDK and server normally match.

## Goals / Non-Goals

**Goals:** drag to mark on any page without the page reacting; keep today's click behaviour; an area an agent can locate in code.

**Non-Goals:** a drawing tool; anything specific to one app; a picture of canvas content.

## Decisions

**Shape.** `Capture.areas?: Area[]`, `Area = { rect, within?: Mark }`, `REPORT_LIMITS.maxAreas = 10`. `within` reuses the element description, so masking rules apply to it unchanged. `rect` is in page coordinates, like a mark's. The SDK omits `areas` when there are none, so such reports are byte-for-byte of today's kind. No migration: captures live in the report blob.

**Drag versus click.** Decided on `pointerdown` / `pointermove` / `pointerup` in the existing window listeners: 5 px for a mouse (as the bar's drag), 10 px for finger and pen. After a drag the following `click` is ignored. `pointermove` (while pressed), `pointercancel`, `touchstart`, `touchmove` and `dragstart` join the swallowed events. `touchstart` and `touchmove` are not `preventDefault`ed, or two fingers could not scroll.

**The browser does the two-finger gestures.** While pointing, an adopted stylesheet on the document sets `touch-action: pinch-zoom !important` (plus no text selection or touch callout) on `html` and all elements, and is removed at the end, before the snapshot. MDN defines `pinch-zoom` as multi-finger panning and zooming, so one finger reaches us as pointer events and the page's own `touch-action: none` is overridden. Alternative: `touch-action: none` and scrolling by hand. Rejected: it loses pinch zoom (an accessibility problem) and momentum. A second pointer or `pointercancel` drops the draft area.

**Iframes get a cover.** While pointing, each iframe has a transparent box over it in the shadow root, placed again on every highlight redraw and every 250 ms. Events on a cover are treated as page events, and the target is found with `document.elementsFromPoint`, skipping Nooted's host, so something lying over the iframe is still the one marked. Alternative: one cover over the whole page. Rejected: it would stop wheel scrolling of inner scroll areas and need its own hit testing for everything.

**An area is anchored to an element.** At release, walk up from the element where the drag began (through shadow hosts) until its box holds the whole rectangle; `body` and `html` don't count. Keep the offset to that box. Highlights then follow scrolling, inner scrollers and fixed elements the same way marks do, and `within` gives an agent something to search for. At Done the page rectangle is computed from the element's box. Alternative: plain page coordinates. Rejected: wrong on fixed canvas apps and inner scrollers.

**Areas outside the viewport stay.** The picture is the viewport at Done, as today. The digest says when an area is not in it. A moving page or game may also have changed between the drag and Done.

**No canvas pixels.** Areas work over a canvas, but the picture there holds only what the recording holds. Reading the canvas at Done is unreliable: a WebGL canvas that draws on demand and does not preserve its buffer reads back empty, and rrweb's canvas recording would have to run before the app creates its context. An app that wants its canvas in screenshots can put a current picture of it in an ordinary `<img>` behind it, which the snapshot holds. The digest warns for `canvas` and `iframe`.

**Without dragging: two corners.** WCAG 2.2 SC 2.5.7 asks for a way with a single pointer without dragging, and a keyboard way alone does not satisfy it. "Mark an area" takes two corners, from taps or from a focusable crosshair, so one mode serves both. Alternative: a preset box with move and resize controls. Rejected: more UI. Keyboard handling for marking elements stays as it is.

**Drawing.** Elements keep their solid outline. Areas are dashed with a tag "Area N", in the same two-tone colours as each surface already uses, so shape and text carry the difference. The hover outline becomes dotted so it can't be mistaken for an area. `markOutlines` adds areas as plain rectangles (`rect - scroll`). `RENDER_VERSION` goes up, as the capture-rendering spec asks when drawing changes.

**Digest.** One line per area under its capture, after the elements, for example: `- Area 1: 120×80 px at 40,300, in <canvas> selector `#table`: 35–66% across, 60–71% down. The picture may not show what a canvas draws.` Percentages are what lets an agent map an area to a canvas's own coordinates.

## Risks / Trade-offs

- [Two-finger scrolling under `pinch-zoom` may not move inner scroll areas, or may differ on iOS. MDN's compatibility data lists Safari 13 for `pinch-zoom`; the behaviour is not verified on a device] → A task tries it on a real iPhone and Android phone before the change is done. Scroll the panel before taking the screenshot is the fallback.
- [One finger no longer scrolls while marking] → The bar says "Two fingers scroll".
- [Page listeners on `window` registered before Nooted still see events; inline or `!important` `touch-action` rules and elements inside the page's own shadow roots are not overridden] → Accepted; rare.
- [Can't scroll inside an iframe while marking] → Scroll it before taking the screenshot.
- [An area on a canvas with a blank picture] → The digest says so and still gives the place.

## Migration Plan

No database change. Old reports have no `areas` and read as before. Going back to an older server is the one catch: it rejects a report with areas with 400 (a queued one is then dropped), and shows stored reports that have areas without their captures until the newer server is back; nothing is deleted. The user restarts their dev server to get the change.
