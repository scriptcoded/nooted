# Spec Delta

## MODIFIED Requirements

### Requirement: Change request digest
`get_feedback` SHALL return a Markdown digest of one item:
- the original report's note, with each `[n]` resolved to that report's capture;
- status, reporter, page URL, report time, device, release and console link;
- the preview URL and, when approved, who approved and when;
- the comment thread, oldest first, each comment with its id, author kind, author name, time and body, and its images listed by `[imgN]` (the last 50 comments, with a line saying how many earlier ones are omitted); a report comment also gives its page URL, release and its own captures, numbered within it;
- per capture, its page URL and viewport.

A point capture SHALL list its selected elements (name, role, text, selector) or say it shows the whole page. A recording SHALL give its duration, start and end pages, captured error messages and its timeline (see Recording timeline). In addition to capture images (see Capture images in the digest), `get_feedback` SHALL return the images of the most recent comment that has any attachments, at most 4, labelled with that comment's author and `[imgN]`; images of earlier comments are only listed in the text.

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

### Requirement: Capture images in the digest
When capture images are available (see `capture-rendering`), `get_feedback` SHALL also include one image per capture: its still, for the original report and for the most recent later report comment that has captures, at most 4 images for each. Each image SHALL be labelled with its capture number and say which report it belongs to (the original request, or the comment's id). When there are more captures, the digest SHALL say which ones to fetch with `get_capture_frames`. When images aren't available or a render fails, the digest SHALL say so in one line and the rest of the response SHALL be unaffected.

#### Scenario: Images included
- **WHEN** images are available and an item has two captures
- **THEN** `get_feedback` returns the digest followed by two images labelled [1] and [2]

#### Scenario: Follow-up images
- **WHEN** the original report has one capture and a later report comment has two
- **THEN** `get_feedback` returns three images, labelled with their report and capture number

#### Scenario: Images unavailable
- **WHEN** the server cannot render images
- **THEN** `get_feedback` returns the full text digest with a line saying images aren't available on this server

### Requirement: Capture frames tool
`get_capture_frames` SHALL take an item id, a capture number and optionally the id of a report comment (default: the original report), follow the same project scope as `get_feedback`, and return:
- for a recording: its timeline and its storyboard (see `capture-rendering`), each still labelled with its caption;
- for a point capture: its description and its still.

An unknown capture number, an unknown comment, or a comment that is not a report SHALL be reported as not found. When images aren't available, the tool SHALL return the text with a line saying so.

#### Scenario: Recording frames
- **WHEN** an agent calls `get_capture_frames` for capture 2 of an item, a recording with a click and a navigation
- **THEN** it receives the timeline and up to 6 captioned stills in time order

#### Scenario: Unknown capture
- **WHEN** an agent asks for capture 7 of an item that has 2 captures
- **THEN** the tool returns a not-found error

#### Scenario: Capture of a later report
- **WHEN** an agent calls `get_capture_frames` with a later report comment's id and capture 1
- **THEN** it receives that capture's description and still, not the original report's capture 1

#### Scenario: Not a report
- **WHEN** an agent passes the id of a plain comment
- **THEN** the tool returns a not-found error

#### Scenario: Other project
- **WHEN** an agent asks for frames of an item in a project its user can't see
- **THEN** the tool returns a not-found error and nothing of the item
