# Spec Delta

## MODIFIED Requirements

### Requirement: MCP endpoint
The system SHALL serve an MCP server over Streamable HTTP at `/mcp`. Requests SHALL carry a valid access token for that resource (see `mcp-authorization`); without one the response SHALL be 401 with a `WWW-Authenticate` challenge.

#### Scenario: Connect with a token
- **WHEN** an MCP client initializes a session at `/mcp` with a valid access token
- **THEN** the server responds and lists the tools `list_projects`, `list_feedback`, `list_changes`, `get_feedback`, `get_capture_frames`, `set_feedback_status`, `upload_attachment`, `add_comment`, `set_preview_url`, `set_preview_state` and `set_agent_activity`

#### Scenario: No token
- **WHEN** a client calls `/mcp` without an access token
- **THEN** the response is 401 with a `WWW-Authenticate` header that points to the protected resource metadata

### Requirement: Change feed
`list_changes` SHALL take a project id, a `since` time (epoch ms, default 0) and an optional cursor, and return items with later activity, oldest first, at most 50 per call, with a cursor. Activity is a new item, a comment, a status or preview URL change, an approval or its withdrawal, or a restart request. Each entry SHALL carry id, status, activity time, approved, latest comment's author kind and time, preview URL and pending restart request time. It SHALL need read access and project scope.

#### Scenario: Poll for new activity
- **WHEN** a runner calls `list_changes` with the activity time of the last entry it saw
- **THEN** it receives only items with later activity, oldest first

#### Scenario: Member comments
- **WHEN** a member comments on an item
- **THEN** the item appears in the next `list_changes` after the previous poll with latest comment author kind `user`

#### Scenario: Restart asked for
- **WHEN** a member asks to restart an item's preview
- **THEN** the next poll returns the item with the time of the request, and its approval is unchanged

#### Scenario: Paging
- **WHEN** 120 items have activity after `since` and the caller follows the cursor
- **THEN** it receives all 120 across three calls without duplicates or gaps, even when items share an activity time

## ADDED Requirements

### Requirement: Preview state tool
`set_preview_state` SHALL take an item id, a state (`starting`, `running`, `restarting`, `crashed` or `stopped`), and for `crashed` a fixed reason and optional log lines. It SHALL require `feedback.collaborate`, follow project scope, and change neither URL, approval nor activity time. A caller SHALL repeat the state at least every 20 seconds. `restarting` SHALL clear a pending restart request.

#### Scenario: Report
- **WHEN** the runner reports `crashed` with reason `exited`
- **THEN** the request shows Crashed, and an approved request stays approved

#### Scenario: Log too long
- **WHEN** a report carries more than 40 lines or 4000 characters
- **THEN** only the last 40 lines within 4000 characters are kept
