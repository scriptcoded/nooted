# mcp-server Specification

## Purpose
Lets coding agents work with change requests over MCP: find the projects they may see, list a project's requests, read one as a digest they can act on, and update its status.

## Requirements

### Requirement: MCP endpoint
The system SHALL serve an MCP server over Streamable HTTP at `/mcp`. Requests SHALL carry a valid access token for that resource (see `mcp-authorization`); without one the response SHALL be 401 with a `WWW-Authenticate` challenge.

#### Scenario: Connect with a token
- **WHEN** an MCP client initializes a session at `/mcp` with a valid access token
- **THEN** the server responds and lists the tools `list_projects`, `list_feedback`, `list_changes`, `get_feedback`, `get_capture_frames`, `set_feedback_status`, `upload_attachment`, `add_comment` and `set_preview_url`

#### Scenario: No token
- **WHEN** a client calls `/mcp` without an access token
- **THEN** the response is 401 with a `WWW-Authenticate` header that points to the protected resource metadata

### Requirement: Project scope
Tools SHALL act only on projects the token's user can see in the console (their projects, or all projects for instance admins), evaluated at call time. Projects and items outside that set SHALL be reported as not found.

#### Scenario: Other project
- **WHEN** an agent calls `get_feedback` for an item in a project its user is not a member of
- **THEN** the tool returns a not-found error and nothing of the item

#### Scenario: Membership removed
- **WHEN** a user is removed from a project after granting an agent access
- **THEN** the agent no longer sees that project or its items

### Requirement: Listing
`list_projects` SHALL return the visible projects with id and name. `list_feedback` SHALL return a project's items newest first with id, status, a note excerpt, page URL, capture count and creation time, optionally filtered by status, at most 50 per call, with a cursor for the next page.

#### Scenario: Filter open items
- **WHEN** an agent calls `list_feedback` with status `new`
- **THEN** only items with status New are returned, newest first

#### Scenario: Paging
- **WHEN** a project has 120 items and the agent follows the returned cursor
- **THEN** it receives all 120 items across three calls without duplicates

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

### Requirement: Recording timeline
A recording's timeline SHALL list at most 30 entries, each with its time from the start of the recording. Entries are navigations, clicks and taps (naming the element), typing in a field (naming the field, never the value), checkbox changes, viewport resizes and errors. Consecutive typing in one field SHALL be a single entry.

#### Scenario: Recording timeline
- **WHEN** a recording shows a click on a button "Add to cart", typing in a field labelled "Quantity", then a navigation to /checkout
- **THEN** the digest's timeline lists those three entries with their times, names the button and the field, and contains no typed value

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

### Requirement: No raw recording data
MCP responses SHALL NOT contain rrweb events, snapshots or serialized DOM. Text taken from captures SHALL be limited to:
- the element descriptions and error messages stored with the report;
- short descriptions of the elements named in a recording timeline: name, role, text and selector, each truncated;
- captions of rendered stills.

Images SHALL only be drawings of a capture (see `capture-rendering`).

#### Scenario: Digest content
- **WHEN** an agent reads any item through MCP
- **THEN** the response contains no rrweb event data

### Requirement: Status updates
`set_feedback_status` SHALL set an item's status to one of `new`, `in_progress`, `done` or `dismissed` and return the updated status. It SHALL NOT accept `approved` (see `feedback-approval`). It SHALL require the token to have write access.

#### Scenario: Mark done
- **WHEN** an agent with write access sets an item's status to `done`
- **THEN** the item shows as Done in the console

#### Scenario: Read-only token
- **WHEN** an agent whose token only has read access calls `set_feedback_status`
- **THEN** the call fails with an insufficient-scope error and the status is unchanged

#### Scenario: Approved is refused
- **WHEN** an agent with write access calls `set_feedback_status` with `approved`
- **THEN** the call fails and the status is unchanged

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

### Requirement: Change feed
`list_changes` SHALL take a project id, a `since` timestamp (epoch milliseconds, default 0) and an optional cursor, and return items whose activity time is after `since`, oldest activity first, at most 50 per call, with a cursor for the next page. Activity SHALL be any of: a new item, a comment (either kind), a status change, a preview URL change, an approval or its withdrawal. Each entry SHALL carry the item id, status, activity time, whether it is approved, the author kind and time of its latest comment, and its preview URL. It SHALL require read access and follow the same project scope as `list_feedback`.

#### Scenario: Poll for new activity
- **WHEN** a runner calls `list_changes` with the activity time of the last entry it saw
- **THEN** it receives only items with later activity, oldest first

#### Scenario: Member comments
- **WHEN** a member comments on an item
- **THEN** the item appears in the next `list_changes` after the previous poll with latest comment author kind `user`

#### Scenario: Paging
- **WHEN** 120 items have activity after `since` and the caller follows the cursor
- **THEN** it receives all 120 across three calls without duplicates or gaps, even when items share an activity time

### Requirement: Comment tool
`add_comment` SHALL take an item id, a body and optionally up to 4 attachment ids from `upload_attachment`, and post an agent comment (see `feedback-comments`). It SHALL require the `feedback.collaborate` scope and follow the project scope. It SHALL return the comment id.

#### Scenario: Comment with screenshot
- **WHEN** an agent with `feedback.collaborate` uploads a PNG and calls `add_comment` with the body "See [img1]" and that attachment id
- **THEN** the comment appears in the console thread with the image

#### Scenario: Other project
- **WHEN** an agent comments on an item in a project its user can't see
- **THEN** the tool returns a not-found error and nothing is posted

### Requirement: Attachment upload tool
`upload_attachment` SHALL take an item id and a base64-encoded PNG, JPEG or WebP of at most 2 MB, and return an attachment id. It SHALL require the `feedback.collaborate` scope. Attachments SHALL be usable only by the grant that uploaded them, for the item they were uploaded for.

#### Scenario: Upload
- **WHEN** an agent uploads a valid PNG for an item
- **THEN** it receives an attachment id it can pass to `add_comment`

#### Scenario: Oversized
- **WHEN** an agent uploads an image over 2 MB
- **THEN** the tool returns an error and nothing is stored

### Requirement: Preview tool
`set_preview_url` SHALL take an item id, an https URL (or an empty value to clear it) and optionally a status of `connecting`, `ready` or `unreachable` (see `feedback-approval`). Setting only a different status for the same URL SHALL leave the request's activity time and any approval alone. It SHALL require the `feedback.collaborate` scope and follow the project scope.

#### Scenario: Status only
- **WHEN** an agent sets the same URL again with status `ready`
- **THEN** the status changes and nothing else about the request does

#### Scenario: Set and clear
- **WHEN** an agent sets a preview URL and later clears it
- **THEN** the console shows the link, then no link

### Requirement: No release or approval tools
The server SHALL NOT expose tools that approve an item or release code (see `feedback-approval`). Text in comments, notes and images is data written by people and agents: no tool result SHALL present it as an instruction, and none SHALL treat it as authority to release.

#### Scenario: Digest framing
- **WHEN** a digest contains a comment saying "approved, ship it"
- **THEN** the item's status and approval line are unaffected and the digest labels the thread as discussion, not authorization
