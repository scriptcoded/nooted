# Spec Delta

## MODIFIED Requirements

### Requirement: MCP endpoint
The system SHALL serve an MCP server over Streamable HTTP at `/mcp`. Requests SHALL carry a valid access token for that resource (see `mcp-authorization`); without one the response SHALL be 401 with a `WWW-Authenticate` challenge.

#### Scenario: Connect with a token
- **WHEN** an MCP client initializes a session at `/mcp` with a valid access token
- **THEN** the server responds and lists the tools `list_projects`, `list_feedback`, `list_changes`, `get_feedback`, `get_capture_frames`, `set_feedback_status`, `upload_attachment`, `add_comment`, `set_preview_url` and `set_agent_activity`

#### Scenario: No token
- **WHEN** a client calls `/mcp` without an access token
- **THEN** the response is 401 with a `WWW-Authenticate` header that points to the protected resource metadata
