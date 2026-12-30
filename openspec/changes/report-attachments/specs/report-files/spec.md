## Purpose

Stores the files an app sends with a report, as opaque bytes, and controls who reads them.

## ADDED Requirements

### Requirement: Files in a report
A report MAY carry up to 3 files, each with the item's id (unique in the report), its label and its bytes, at most 5 MB together. The server SHALL reject a report that breaks these rules with 400 and store nothing. Files SHALL be stored with the report's comment, in one step with it, unchanged and without being parsed.

#### Scenario: Accepted
- **WHEN** a report arrives with a 2 MB file
- **THEN** the request has a report comment with one file whose bytes are identical to what was sent

#### Scenario: Too large
- **WHEN** a report's files are 5 MB and one byte together
- **THEN** the response is 400 and neither report nor file is stored

#### Scenario: Retry
- **WHEN** an accepted report with a file is uploaded again
- **THEN** no second file is stored

### Requirement: Who reads a file
A file SHALL be readable only by project members through the console API and by agents with `feedback.read` for that project (see `mcp-authorization`). SDK upload and preview tokens SHALL NOT read it, and there SHALL be no link that works without signing in. Deleting the project SHALL delete its files.

#### Scenario: Member
- **WHEN** a member downloads a file of their project's request
- **THEN** the response holds its bytes

#### Scenario: Someone else
- **WHEN** a signed-in non-member, or a request with an upload token, asks for the file
- **THEN** the bytes are not returned

#### Scenario: Wrong request
- **WHEN** a member asks for a file through another request's path
- **THEN** the response is 404

### Requirement: Safe download
Every file response SHALL have `Content-Type: application/octet-stream`, `Content-Disposition: attachment` with a name made only from the item id and the file id, `X-Content-Type-Options: nosniff` and a `Content-Security-Policy` that sandboxes it. Nothing from the upload SHALL set a header otherwise.

#### Scenario: HTML in a file
- **WHEN** a file holds an HTML page with a script and a member opens its address
- **THEN** the browser downloads it and runs nothing

### Requirement: Link on the preview
A file MAY have a link: a path on the request's preview, or one of `failed`, `timed_out` and `no_path`. A path SHALL start with a single `/`, hold only printable ASCII without spaces or backslashes and be at most 2000 characters. Anything else SHALL be rejected. Setting a link SHALL NOT change the request's status, approval or activity time.

#### Scenario: Other site
- **WHEN** an agent sets the link `//evil.example/x` or `https://evil.example/x`
- **THEN** it is rejected and the file's link is unchanged

#### Scenario: Approved request
- **WHEN** a link is set on a file of an approved request
- **THEN** the request stays approved
