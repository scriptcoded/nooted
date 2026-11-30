# Spec Delta

## MODIFIED Requirements

### Requirement: Report upload
The system SHALL accept reports at `POST /api/sdk/reports`, authorized by an upload token, with a gzip-compressed JSON body (`Content-Encoding: gzip`). A stored report SHALL produce, in one step, a new feedback item with status **New** and that report as the item's first comment (see `feedback-comments`), and the response SHALL be 201 with the item id.

#### Scenario: Successful upload
- **WHEN** the SDK uploads a valid gzipped report with a valid token
- **THEN** the response is 201 with `{ id }` and a feedback item with status New exists in the token's project, whose first comment is that report with its captures

#### Scenario: Missing token
- **WHEN** a report is uploaded without an `Authorization: Bearer` token
- **THEN** the response is 401

### Requirement: Raw report storage
The system SHALL store each accepted report's raw payload unchanged, linked to its report comment, so that digests can be built or rebuilt from it later. The raw payload as a whole SHALL NOT be exposed through the console API; the item detail and capture endpoints of `feedback-detail` MAY serve parts of it (metadata and captures) to project members.

#### Scenario: Raw data kept
- **WHEN** a report is accepted
- **THEN** its raw payload is stored and can be read back byte for byte by the server

#### Scenario: Raw payload not served
- **WHEN** a member uses the console API
- **THEN** no endpoint returns the stored payload as a whole or the compressed blob

### Requirement: Feedback list
Project members SHALL be able to list a project's feedback items, newest first, with id, note, page URL, reporter, status, creation time and the number of captures of the original report.

#### Scenario: Member lists feedback
- **WHEN** a member opens a project's feedback list
- **THEN** they see its items, newest first

#### Scenario: Non-member
- **WHEN** a non-member requests a project's feedback list
- **THEN** the response is 404

#### Scenario: Capture count
- **WHEN** a report with two captures has been accepted
- **THEN** its list entry has a capture count of 2, and later report comments do not change it
