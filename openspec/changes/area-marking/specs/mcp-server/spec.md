# Spec Delta

## MODIFIED Requirements

### Requirement: Change request digest
`get_feedback` SHALL return a Markdown digest of one item:
- the original report's note, with each `[n]` resolved to that report's capture;
- status, reporter, page URL, report time, device, release and console link;
- the preview URL and, when approved, who approved and when;
- the comment thread, oldest first, each comment with its id, author kind, author name, time and body, and its images listed by `[imgN]` (the last 50 comments, with a line saying how many earlier ones are omitted); a report comment also gives its page URL, release and its own captures, numbered within it;
- per capture, its page URL and viewport.

A point capture SHALL list its selected elements (name, role, text, selector) and its areas (see Areas in the digest), or say it shows the whole page when it has neither. A recording SHALL give its duration, start and end pages, captured error messages and its timeline (see Recording timeline). In addition to capture images (see Capture images in the digest), `get_feedback` SHALL return the images of the most recent comment that has any attachments, at most 4, labelled with that comment's author and `[imgN]`; images of earlier comments are only listed in the text.

#### Scenario: Point capture in the digest
- **WHEN** an item's note says "Make [1] bigger" and capture 1 selected an "Add to cart" button
- **THEN** the digest shows the note and, under capture 1, the element "Add to cart" with role button and its selector

#### Scenario: Recording in the digest
- **WHEN** an item has a 12-second recording during which an error "x is undefined" was captured
- **THEN** the digest describes the recording as 0:12 and lists the error message

#### Scenario: Older report
- **WHEN** the item was stored before captures existed
- **THEN** the digest contains the note and available metadata and says the report has no captures

#### Scenario: Thread in the digest
- **WHEN** an item has a user comment, then an agent comment with one screenshot
- **THEN** the digest lists both in order with author kind and name, and the screenshot is returned as an image labelled with its comment and `[img1]`

#### Scenario: Follow-up report in the digest
- **WHEN** a request's thread has the original report and a later report comment with a capture of a button
- **THEN** the digest lists the later comment with its id, note and its capture 1 with the selected element, separate from the original report's captures

#### Scenario: Long thread
- **WHEN** an item has 80 comments
- **THEN** the digest contains the latest 50 and says 30 earlier comments are omitted

## ADDED Requirements

### Requirement: Areas in the digest
For each area the digest SHALL give its number as drawn in the image, size and place on the page and, when known, the element holding it (name, role or tag, selector) and where in that element it is, in percent. It SHALL say when an area is partly or wholly outside the pictured viewport, and, for a canvas or iframe, that the picture may not show its content.

#### Scenario: Area on a canvas
- **WHEN** a capture has an area over the lower right quarter of a canvas
- **THEN** the digest lists "Area 1" with its size and place, the canvas and its selector, 50-100% across and down, and that the picture may not show what the canvas draws

#### Scenario: Area only
- **WHEN** a capture has areas and no selected elements
- **THEN** the digest lists the areas and does not say the whole page was pointed at

#### Scenario: Scrolled away
- **WHEN** the reporter scrolled so that an area was above the viewport at Done
- **THEN** the digest says that area is not in the picture
