# Spec Delta

## MODIFIED Requirements

### Requirement: Report upload
The system SHALL accept reports at `POST /api/sdk/reports`, authorized by an upload token, with a gzip-compressed JSON body (`Content-Encoding: gzip`). A report sent with an ordinary upload token SHALL produce, in one step, a new feedback item with status **New** and that report as the item's first comment (see `feedback-comments`), and the response SHALL be 201 with the item id. A report sent with a preview token (see `preview-feedback`) SHALL instead be added as a report comment on that token's request, and the response SHALL be 201 with the request id and the comment id.

#### Scenario: Successful upload
- **WHEN** the SDK uploads a valid gzipped report with a valid token
- **THEN** the response is 201 with `{ id }` and a feedback item with status New exists in the token's project, whose first comment is that report with its captures

#### Scenario: Report with a preview token
- **WHEN** a valid gzipped report is uploaded with a preview token for request R
- **THEN** the response is 201 with R's id and the new comment's id, R gains a report comment with that report's note and captures, and no new request is created

#### Scenario: Missing token
- **WHEN** a report is uploaded without an `Authorization: Bearer` token
- **THEN** the response is 401

### Requirement: Origin enforcement
SDK endpoints SHALL answer CORS requests only for the token's project's allowed origins, or, for a preview token, only for the one origin the token was issued for. They SHALL reject requests whose `Origin` header is present and not allowed, with 403. A preflight carries no token, so it SHALL be answered for an origin that is allowed on some project or is the origin of a live preview token.

#### Scenario: Allowed origin
- **WHEN** an upload comes from an allowed origin
- **THEN** the response carries `Access-Control-Allow-Origin` set to that origin

#### Scenario: Preview origin
- **WHEN** an upload with a preview token comes from the origin the token was issued for
- **THEN** the response carries `Access-Control-Allow-Origin` set to that origin, although that origin is not in the project's list

#### Scenario: Preview token elsewhere
- **WHEN** a preview token is used from any other origin
- **THEN** the response is 403 and nothing is stored

#### Scenario: Foreign origin
- **WHEN** an upload with a valid token comes from an origin not in the project's list
- **THEN** the response is 403 and nothing is stored
