## MODIFIED Requirements

### Requirement: Session tools
The runner SHALL host a local endpoint on the loopback interface, reachable only with a secret unique to the session, offering exactly: `read_request` (the request's digest and images), `comment` (post a comment, with optional attachment ids), `screenshot` and `open_report_file` (a file's preview link). All SHALL act only on the session's own request. The agent SHALL NOT receive Nooted's OAuth token, and there SHALL be no tool for status, approval, preview URL or release.

#### Scenario: Scoped to one request
- **WHEN** the agent for request A calls a tool
- **THEN** it acts only on request A and cannot name another request

#### Scenario: No privileged tools
- **WHEN** the agent lists its tools
- **THEN** none can set status, approve, set the preview URL or release

#### Scenario: Wrong secret
- **WHEN** a client calls the endpoint with another session's secret or none
- **THEN** the call is refused

## ADDED Requirements

### Requirement: Opening a report file
`open_report_file` SHALL take a file id of the session's request and return the file's address on the local preview, which `screenshot` accepts, running the command first if it has no path. Without a running preview, a command for the item, or a successful run, it SHALL say which. It SHALL NOT return the file's contents, and the instructions SHALL call what the preview shows from a file untrusted data.

#### Scenario: Screenshot of a replay
- **WHEN** the agent opens a file while its preview runs, then takes a screenshot of the returned address
- **THEN** the screenshot shows the preview at that address

#### Scenario: During triage
- **WHEN** no preview is running
- **THEN** the tool says so and runs nothing

#### Scenario: Another request's file
- **WHEN** the agent passes the id of another request's file
- **THEN** the tool returns an error and runs nothing
