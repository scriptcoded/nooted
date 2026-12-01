# feedback-approval Specification

## Purpose
Gives a signed-in person an explicit, tamper-resistant way to say a change is good to ship, and lets an agent link a running preview, without giving any agent a way to approve or release.

## Requirements

### Requirement: Approve action
Project members SHALL be able to approve an item from its console page. Approving SHALL set the status to `approved` and record who approved and when. The action SHALL be available only through the console API with a session; no MCP tool and no access token SHALL be able to approve.

#### Scenario: Member approves
- **WHEN** a member presses Approve on an item
- **THEN** the item's status is Approved and the page shows who approved it and when

#### Scenario: Non-member
- **WHEN** a non-member requests approval of an item
- **THEN** the response is 404 and the status is unchanged

#### Scenario: Token cannot approve
- **WHEN** a request to the approve endpoint carries an MCP access token instead of a session
- **THEN** the response is 401 and the status is unchanged

### Requirement: One primary action per stage
The console request page SHALL offer one primary action for the stage the request is in: **Start work** (which sets the status to In progress) while the request is New, and **Approve** while it is In progress. Approve SHALL be disabled, with an explanation, while a live activity report says the agent is working or the request is queued. Neither SHALL be offered once the request is Approved, Done or Dismissed.

#### Scenario: New request
- **WHEN** a member opens a New request
- **THEN** the page offers Start work and not Approve, and pressing Start work sets it to In progress

#### Scenario: Agent still working
- **WHEN** a member opens an In progress request whose live activity is `implementing`
- **THEN** Approve is shown disabled with a note that the agent is still working

#### Scenario: Ready for review
- **WHEN** the agent is waiting for review, or the runner is not responding, or no activity is reported
- **THEN** Approve is enabled

### Requirement: Approval is current
An approval SHALL cover the item as it stood when approved. If an agent posts a comment, uploads and references an attachment, or changes the preview URL after approval, the item SHALL return to In progress and the approval record SHALL be cleared. A human comment SHALL NOT withdraw approval.

#### Scenario: Agent changes after approval
- **WHEN** an approved item receives an agent comment
- **THEN** its status is In progress and it no longer shows as approved

#### Scenario: Member comments after approval
- **WHEN** a member comments on an approved item
- **THEN** the item stays approved

### Requirement: Withdrawing approval
A member SHALL be able to change an approved item to any other status from the console. The approval record SHALL be cleared.

#### Scenario: Withdraw
- **WHEN** a member sets an approved item to In progress
- **THEN** the item shows no approval

### Requirement: Preview URL
An item SHALL have an optional preview URL, set and cleared by agents with the `feedback.collaborate` scope. It SHALL be an `https` URL of at most 2048 characters. The console SHALL show it as a link that opens in a new tab without sending the referrer, together with its host. A preview MAY also have a status set by the agent that reports it: `connecting` (published but not answering yet), `ready` or `unreachable`; the console SHALL show it next to the link as "Connecting…", "Ready" or "Not responding". Changing only the status of an unchanged URL SHALL NOT change the request's activity time or withdraw an approval.

#### Scenario: Agent sets a preview
- **WHEN** an agent sets `https://abc.trycloudflare.com` as an item's preview URL
- **THEN** the item page shows a link to it

#### Scenario: Connecting
- **WHEN** an agent sets a preview URL with status `connecting` and later `ready` for the same URL
- **THEN** the item page shows the link with "Connecting…", then "Ready", without a reload, and an approval is not withdrawn by the second call

#### Scenario: Unsafe URL
- **WHEN** an agent sets a preview URL that is `javascript:`, `http:` or `data:`
- **THEN** it is rejected and the previous value is kept

#### Scenario: Clear
- **WHEN** an agent clears the preview URL
- **THEN** the item shows no preview link

### Requirement: No release path through MCP
The MCP server SHALL NOT offer any tool that merges, pushes, tags, deploys or otherwise releases code, and no tool that sets the `approved` status or edits approval records. What releasing means, and acting on approval, SHALL be the responsibility of software running outside Nooted that reads the item.

#### Scenario: Tool inventory
- **WHEN** an MCP client lists the tools
- **THEN** none can approve an item or release a change
