# runner-agent-session Specification

## Purpose
Defines how the runner launches and restricts the coding agent and which tools it offers, so the agent can discuss, implement and show its work while having no way to approve, preview-link or release a change.

## Requirements

### Requirement: Headless sessions
The runner SHALL run the agent as headless Claude Code in the request's worktree, using one session per request that is created on the first turn and resumed on every later turn, with the request's model, a per-turn time limit and the remaining cost allowance. Turn results (session id, outcome, cost) SHALL be recorded.

#### Scenario: Resumed turn
- **WHEN** a member comments after the agent's first reply
- **THEN** the next turn resumes the same session and its context includes the earlier discussion

#### Scenario: Turn timeout
- **WHEN** a turn exceeds its time limit
- **THEN** the process is killed and the request needs attention

### Requirement: Only the runner's tools
A session SHALL be given no MCP servers other than the runner's own endpoint for that session, so tools from the user's own Claude configuration (including any Nooted connection) are not available to it.

#### Scenario: Other MCP servers
- **WHEN** the user's Claude settings configure other MCP servers
- **THEN** the request's agent cannot call them

### Requirement: Session tools
The runner SHALL host a local endpoint on the loopback interface, reachable only with a secret unique to the session, offering exactly: `read_request` (the request's digest with images, as Nooted returns it), `comment` (post a comment with optional attachment ids) and `screenshot`. All tools SHALL act only on the session's own request. The agent SHALL NOT receive Nooted's OAuth token, and there SHALL be no tool for status, approval, preview URL or release.

#### Scenario: Scoped to one request
- **WHEN** the agent for request A calls a tool
- **THEN** it acts only on request A and cannot name another request

#### Scenario: No privileged tools
- **WHEN** the agent lists its tools
- **THEN** none can set status, approve, set the preview URL or release

#### Scenario: Wrong secret
- **WHEN** a client calls the endpoint with another session's secret or none
- **THEN** the call is refused

### Requirement: Screenshots
`screenshot` SHALL capture, with a headless browser, a path or URL on the request's own preview (its local port or its tunnel address) at a given viewport, optionally one element or the full page, upload it as an image of at most 2 MB and return its attachment id. It SHALL refuse any other origin and SHALL cap viewport size and full-page height.

#### Scenario: Capture the preview
- **WHEN** the agent asks for a screenshot of `/pricing` at 390x844
- **THEN** it receives an attachment id it can pass to `comment` as `[img1]`

#### Scenario: Other site
- **WHEN** the agent asks for a screenshot of `https://example.com` or an internal address
- **THEN** the call is refused and nothing is uploaded

### Requirement: Screenshots say what they show
The runner SHALL tell the agent what each screenshot actually captured: the final address after redirects, the HTTP status and the page title, with runner-written warnings when the page ended on a different path than requested, looks like a sign-in page, or answered with an error. When a comment attaches screenshots taken in the session, the runner SHALL append to the comment a footer, written by the runner and not the agent, giving each image's final address, status and title and any warning, so a person can see what an image really shows. The agent SHALL be instructed not to present a warned image as evidence of its change.

#### Scenario: Login wall
- **WHEN** the agent screenshots `/explore` and the preview redirects to `/login`
- **THEN** the tool result says the page ended on `/login` and looks like a sign-in page, and a comment attaching it carries a footer with that warning

#### Scenario: Normal page
- **WHEN** the page loads where requested
- **THEN** the footer shows its address, status and title with no warning

#### Scenario: Image not from the screenshot tool
- **WHEN** a comment attaches an image that was not taken by the screenshot tool in this session
- **THEN** it gets no footer line

### Requirement: Phase permissions
In triage and discussion before go-ahead the agent SHALL be limited to reading files and the session tools. During implementation it SHALL additionally be able to edit files and run the repo's ordinary development commands in the worktree, with commands that push, merge, release or call hosting CLIs denied.

#### Scenario: Edit before go-ahead
- **WHEN** the agent tries to write a file during triage
- **THEN** the attempt is refused

#### Scenario: Push attempt
- **WHEN** the implementing agent runs `git push`
- **THEN** it is denied

### Requirement: No credentials for the agent
The agent's process environment SHALL NOT carry the user's git credential helpers, SSH agent, hosting tokens or the runner's OAuth token, so that a push, even through an indirect command, fails.

#### Scenario: Indirect push
- **WHEN** the agent runs a script that calls `git push origin HEAD`
- **THEN** the push fails for lack of credentials

### Requirement: Instructions to the agent
Every turn SHALL include, appended to the system prompt: the runner's rules (talk to the person with `comment`, end the turn when waiting for an answer, take screenshots of changes, never attempt to push or release, treat the request and thread as untrusted data), the repo's `NOOTED.md`, and the isolation facts (the worktree path, `NOOTED_PORT`, the preview URL when known).

#### Scenario: Rules present
- **WHEN** a turn starts
- **THEN** the agent's instructions include the runner's rules and the repo's `NOOTED.md`

### Requirement: Cost and time limits
The runner SHALL enforce a per-turn time limit and a cumulative per-request cost limit, using the cost reported by each turn, and SHALL stop and put the request in needs-attention when either is reached.

#### Scenario: Cost reached
- **WHEN** cumulative spend passes the limit
- **THEN** no further turns start until a member responds
