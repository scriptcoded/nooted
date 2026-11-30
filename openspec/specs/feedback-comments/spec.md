# feedback-comments Specification

## Purpose
Lets project members and connected agents discuss a change request in a thread on the item, with screenshots from the agent, so requests can be clarified and answered inside Nooted.

## Requirements

### Requirement: Comment thread
Each feedback item SHALL have a thread of comments in the order they were posted (the console lists them newest first, MCP digests oldest first). A comment SHALL have a body of 1 to 4000 characters, an author kind (`user` or `agent`), an author name and a creation time. Comments SHALL be immutable once posted.

#### Scenario: Member comments
- **WHEN** a project member posts "Do you want the button or the link restyled?" on an item
- **THEN** the thread shows it as a user comment with their name and time

#### Scenario: Empty or oversized body
- **WHEN** a comment with an empty body, or one over 4000 characters, is posted
- **THEN** it is rejected and the thread is unchanged

#### Scenario: Non-member
- **WHEN** a non-member requests or posts to an item's thread
- **THEN** the response is 404 and nothing of the item is revealed

### Requirement: Agent comments
A connected agent whose token has the `feedback.collaborate` scope SHALL be able to post a comment on an item in a project its user can see. The comment SHALL be shown as an agent comment, labelled with the name of the connected client and the user who granted access.

#### Scenario: Agent replies
- **WHEN** an agent with `feedback.collaborate` posts a comment on an item
- **THEN** the console thread shows it as an agent comment labelled with the client name

#### Scenario: Missing scope
- **WHEN** an agent with only `feedback.read` and `feedback.write` posts a comment
- **THEN** the call fails with an insufficient-scope error and the thread is unchanged

### Requirement: Image attachments
An agent comment SHALL be able to carry up to 4 image attachments. Each SHALL be a PNG, JPEG or WebP of at most 2 MB, identified by its actual content rather than a declared type. The comment body SHALL be able to refer to them as `[img1]` to `[img4]` in attachment order. Attachments SHALL be uploaded before the comment and become visible only once a comment references them.

#### Scenario: Screenshot in a comment
- **WHEN** an agent uploads a PNG and posts a comment "Done, see [img1]" referencing it
- **THEN** the console shows the comment with the image inline where `[img1]` appears

#### Scenario: Not an image
- **WHEN** an agent uploads bytes that are not PNG, JPEG or WebP, whatever type it declares
- **THEN** the upload is rejected

#### Scenario: Too large or too many
- **WHEN** an agent uploads an image over 2 MB, or references more than 4 attachments in one comment
- **THEN** the upload or comment is rejected

#### Scenario: Unreferenced upload
- **WHEN** an agent uploads an image and never posts a comment referencing it
- **THEN** the image is not visible anywhere and is removed after a day

#### Scenario: Another agent's upload
- **WHEN** a comment references an attachment uploaded by a different grant or for a different item
- **THEN** the comment is rejected

### Requirement: Attachment access
An attachment SHALL be served only to signed-in members of its item's project, with its detected content type, `X-Content-Type-Options: nosniff` and private caching. Anyone else SHALL get 404.

#### Scenario: Member views
- **WHEN** a member opens an attachment URL from the thread
- **THEN** the image is returned

#### Scenario: Non-member
- **WHEN** a non-member requests an attachment URL
- **THEN** the response is 404

### Requirement: Thread display
The console item page SHALL show the thread below the item with the composer for members at the top of it and the comments under the composer, newest first. Agent and user comments SHALL be visually distinguished. Bodies SHALL be shown as plain text with `[imgN]` tokens rendered as the image.

#### Scenario: Plain text only
- **WHEN** a comment body contains HTML or Markdown
- **THEN** it is shown literally and nothing is interpreted or executed

### Requirement: Thread lifecycle
Comments and attachments SHALL be deleted with their item, including their stored images.

#### Scenario: Item removed
- **WHEN** an item is deleted, for instance by project retention
- **THEN** its comments, attachment records and image files are removed
