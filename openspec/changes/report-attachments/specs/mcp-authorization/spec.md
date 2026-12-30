## MODIFIED Requirements

### Requirement: Token boundaries
Access tokens SHALL be accepted only by `/mcp` and the report file downloads under it (`/mcp/report-files/<id>`), and only when issued for that resource. A download SHALL require `feedback.read` and follow the project scope. The console API SHALL keep accepting only session cookies.

#### Scenario: Token on the console API
- **WHEN** a request to `/api/projects` carries an MCP access token as a bearer token
- **THEN** the response is 401

#### Scenario: Download with a token
- **WHEN** an agent with `feedback.read` requests a file of a project its user can see
- **THEN** the response holds the file's bytes

#### Scenario: Download without access
- **WHEN** the token is missing or expired, or the file belongs to a project its user can't see
- **THEN** the response is 401 or 404 respectively, without the bytes
