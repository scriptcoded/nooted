# report-ingestion Specification

## Purpose

Accepts feedback reports (note, frozen rrweb buffer and capture metadata) from the SDK, stores the raw data safely and turns each report into a feedback item.

## Requirements

### Requirement: Report upload
The system SHALL accept reports at `POST /api/sdk/reports`, authorized by an upload token, with a gzip-compressed JSON body (`Content-Encoding: gzip`). A stored report SHALL produce, in one step, a new feedback item with status **New** and that report as the item's first comment (see `feedback-comments`), and the response SHALL be 201 with the item id.

#### Scenario: Successful upload
- **WHEN** the SDK uploads a valid gzipped report with a valid token
- **THEN** the response is 201 with `{ id }` and a feedback item with status New exists in the token's project, whose first comment is that report with its captures

#### Scenario: Missing token
- **WHEN** a report is uploaded without an `Authorization: Bearer` token
- **THEN** the response is 401

### Requirement: Idempotent retries
The system SHALL treat a report whose client report id was already accepted in the same project as a retry. It SHALL return the existing item id instead of creating a duplicate.

#### Scenario: Retried upload
- **WHEN** the SDK retries an upload that had already succeeded, with the same client report id
- **THEN** the response is 200 with the existing item id and no new item is created

### Requirement: Size limits
The system SHALL reject compressed bodies larger than 10 MB and payloads that decompress to more than 100 MB, with 413. It SHALL stop decompressing as soon as the limit is exceeded.

#### Scenario: Gzip bomb
- **WHEN** a 1 MB body decompresses to more than 100 MB
- **THEN** the response is 413 and decompression stops at the limit

### Requirement: Origin enforcement
SDK endpoints SHALL answer CORS requests only for the token's project's allowed origins. They SHALL reject requests whose `Origin` header is present and not allowed, with 403.

#### Scenario: Allowed origin
- **WHEN** an upload comes from an allowed origin
- **THEN** the response carries `Access-Control-Allow-Origin` set to that origin

#### Scenario: Foreign origin
- **WHEN** an upload with a valid token comes from an origin not in the project's list
- **THEN** the response is 403 and nothing is stored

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

### Requirement: Report contents
A report SHALL contain a client-generated report id (UUID), a note (1 to 10,000 characters), the page URL, the report time, the user agent, viewport width, height and device pixel ratio, a list of 0 to 10 captures, and optionally a release identifier. The system SHALL reject invalid payloads with 400 and a description of the problem.

#### Scenario: Empty note
- **WHEN** a report has an empty note
- **THEN** the response is 400 and nothing is stored

#### Scenario: No captures
- **WHEN** a report has a note and an empty capture list
- **THEN** it is accepted and a feedback item is created

#### Scenario: Too many captures
- **WHEN** a report has 11 captures
- **THEN** the response is 400

#### Scenario: Old report format
- **WHEN** a report carries a top-level `events` list instead of captures
- **THEN** the response is 400

### Requirement: Capture validation
Each capture SHALL have a number from 1 to 10 that is unique in the report, a URL, a capture time, the viewport size, the scroll position, rrweb events that include a full snapshot, and 0 to 20 marked-element descriptions. Every `[n]` token in the note SHALL refer to a capture in the report. The system SHALL reject reports that break these rules with 400.

#### Scenario: Token without capture
- **WHEN** the note contains "[3]" and the report has captures 1 and 2
- **THEN** the response is 400

#### Scenario: Duplicate capture number
- **WHEN** two captures in a report both have number 1
- **THEN** the response is 400

#### Scenario: Capture without snapshot
- **WHEN** a capture's events contain no full snapshot
- **THEN** the response is 400

#### Scenario: Unreferenced capture
- **WHEN** a report has captures 1 and 2 and the note only mentions "[1]"
- **THEN** it is accepted
