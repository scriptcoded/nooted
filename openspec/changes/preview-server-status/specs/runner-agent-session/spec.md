# Spec Delta

## MODIFIED Requirements

### Requirement: Session tools
The runner SHALL host a loopback endpoint, reachable only with a per-session secret, offering exactly: `read_request` (the request's digest with images, as Nooted returns it), `comment` (with optional attachment ids), `screenshot` and `restart_preview`. All tools SHALL act only on the session's own request. The agent SHALL NOT receive Nooted's OAuth token, and there SHALL be no tool for status, approval, preview URL or release.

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

### Requirement: Restarting the preview
`restart_preview` SHALL restart the request's preview, wait until it runs or has failed, and return which, with the last 40 lines of output marked as data. It SHALL refuse when no preview has been started for the request, and after 3 calls in a turn. It SHALL NOT reset the automatic restart limit. The instructions SHALL tell the agent to use it instead of starting or stopping the server, and not to copy log lines into comments.

#### Scenario: After a new dependency
- **WHEN** the implementing agent calls `restart_preview` and the server comes up
- **THEN** it is told the preview is running

#### Scenario: Triage
- **WHEN** the agent calls it before any preview was started
- **THEN** it is told that the preview starts when work starts
