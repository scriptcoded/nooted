# Spec Delta

## MODIFIED Requirements

### Requirement: Quick tunnel and preview URL
Without a preview domain, after readiness the runner SHALL run `cloudflared tunnel --url` for the slot's port and publish its `https://*.trycloudflare.com` URL at once. With or without a domain, the preview SHALL be Starting or Restarting until the address answers, then Running; after 90 seconds Crashed (address not reachable), and Running if it answers later. A quick tunnel that exits SHALL be restarted and the new address published. A report for an old address SHALL never apply to a newer one.

#### Scenario: Preview link
- **WHEN** the tunnel is up
- **THEN** the request page in Nooted shows the public link

#### Scenario: Not connected yet
- **WHEN** the tunnel has printed its address but Cloudflare still answers that the tunnel is not connected
- **THEN** the preview is Starting, and Running once the address answers

#### Scenario: Never answers
- **WHEN** the address has not answered after 90 seconds
- **THEN** the preview is Crashed, "the address doesn't answer"

#### Scenario: Answers late
- **WHEN** such an address starts to answer
- **THEN** the preview is Running without anyone doing anything

#### Scenario: Tunnel dies
- **WHEN** the cloudflared process of a quick tunnel exits during review
- **THEN** the preview is Restarting, and the preview URL is updated to the new address

## ADDED Requirements

### Requirement: Crash detection
A running preview SHALL count as crashed when its `start` process exits without the runner stopping it, or when 3 checks in a row, 10 seconds apart, of the `ready` path on its port get no HTTP answer within 10 seconds. Any HTTP answer, also an error, SHALL count as alive. This SHALL also apply while an agent turn runs.

#### Scenario: Process dies
- **WHEN** the dev server process exits during review
- **THEN** the runner notices at once

#### Scenario: Compile error
- **WHEN** the app answers 500 while the agent is editing
- **THEN** nothing is restarted

### Requirement: Automatic restarts
The runner SHALL restart a preview that crashed after running, at most 3 times in 10 minutes, after 2, 10 and 30 seconds, and then leave it Crashed with its last output. It SHALL NOT do so for an Approved request. A crash SHALL NOT post a comment, end a turn or put the request in needs-attention. A preview that fails its first start is handled as before.

#### Scenario: Recovers
- **WHEN** the dev server dies once and starts again
- **THEN** the preview goes Restarting then Running, with the same address

#### Scenario: Keeps dying
- **WHEN** it dies a fourth time within 10 minutes
- **THEN** it stays Crashed until someone asks for a restart or the request moves on

### Requirement: Restart on request
The runner SHALL act on each restart request once, on the poll that returns it, also during an agent turn. With a slot it SHALL stop the dev server, run the `requires` checks and `start`, and keep a tunnel whose address answers; without one it SHALL start the preview from scratch. A request's preview operations SHALL run one at a time. A failure SHALL leave it Crashed with no comment. It SHALL NOT resume a needs-attention request.

#### Scenario: During a turn
- **WHEN** a restart is asked for while the agent is implementing
- **THEN** the preview restarts and the turn goes on

#### Scenario: Restart fails
- **WHEN** `start` exits during a requested restart
- **THEN** the preview is Crashed and the request's phase and thread are unchanged

#### Scenario: Teardown wins
- **WHEN** the request is dismissed during a restart
- **THEN** the restart is abandoned and no process is left running

### Requirement: State reports
The runner SHALL report each preview's state when it changes and every 20 seconds while it tracks the request. On a clean shutdown it SHALL report Stopped, and after a start it SHALL report Stopped for a preview it does not bring back. A Nooted that lacks state reports SHALL be logged once and otherwise served as before.

#### Scenario: Shutdown
- **WHEN** the runner is stopped
- **THEN** its previews are shown as Stopped

#### Scenario: Older server
- **WHEN** Nooted has no `set_preview_state`
- **THEN** previews work as before and the log says once that states are not shown
