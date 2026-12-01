# Spec Delta

## Purpose

Lets a member give feedback on a running preview of a change, with the Nooted button and no sign-in, so that what they point at lands as a report comment on the request being reviewed instead of as a new request.

## ADDED Requirements

### Requirement: Preview token
A preview token SHALL be an opaque random value, stored only as a hash, bound to one member, one project, one request and one origin (the origin of that request's preview URL when it was issued), and valid for 4 hours. It SHALL authorize only sending reports to its request, reading its own details (see Token details) and revoking itself; every other API SHALL reject it. Issuing a new token for the same member and request SHALL revoke that member's earlier ones.

#### Scenario: Scope
- **WHEN** a preview token is used to list requests, read a request or send a report to another request
- **THEN** the call is rejected

#### Scenario: Expiry
- **WHEN** a report is sent with a preview token issued more than 4 hours ago
- **THEN** the upload is rejected with 401

#### Scenario: Replaced
- **WHEN** a member opens the preview again from the same request
- **THEN** the token from the first opening no longer works

### Requirement: Issuing a preview token
Project members SHALL be able to get a preview link from a request page. The console API SHALL issue the token only to a signed-in member of the request's project (a session, not an access token), only while the request is New, In progress or Approved and has an https preview URL, and SHALL answer with the preview URL carrying the token as a `nooted` fragment parameter and with the token's expiry, marked as not to be cached. It SHALL answer 404 to non-members and unknown requests.

#### Scenario: Member gets a link
- **WHEN** a member asks for a preview link on a request whose preview URL is `https://abc.trycloudflare.com`
- **THEN** the answer is `https://abc.trycloudflare.com/#nooted=<token>` with an expiry 4 hours ahead

#### Scenario: No preview
- **WHEN** the request has no preview URL, or an http one
- **THEN** no token is issued and the answer says why

#### Scenario: Finished request
- **WHEN** the request is Done or Dismissed
- **THEN** no token is issued

#### Scenario: Preview still connecting
- **WHEN** the preview's status is `connecting`
- **THEN** no token is issued and the answer says the preview is still connecting

#### Scenario: Not a member
- **WHEN** a non-member, or a client with an access token instead of a session, asks for a link
- **THEN** the response is 404 or 401 and no token is issued

### Requirement: Token ends with the request
A preview token SHALL stop working as soon as its request is Done or Dismissed, or when it expires or is replaced.

#### Scenario: Dismissed
- **WHEN** a request is dismissed while a preview token for it is still within its 4 hours
- **THEN** a report sent with that token is rejected with 401

### Requirement: Reports from a preview are comments
A report sent with a preview token SHALL become a report comment on the token's request, authored by the member the token was issued to, and SHALL be accepted under the same rules as any report (see `report-ingestion`), idempotent by its client report id. It SHALL leave an approval in place. At most 50 reports SHALL be accepted per token; further ones SHALL be rejected with 429.

#### Scenario: Pointing at something
- **WHEN** a member points at an element on the preview and sends the report
- **THEN** the request's thread gains a report comment by that member with the element as a capture

#### Scenario: Retry
- **WHEN** the SDK retries a report that was already accepted
- **THEN** no second comment is created

#### Scenario: Too many
- **WHEN** a token has already been used for 50 reports
- **THEN** the next report is rejected with 429

### Requirement: Token details
A preview token SHALL be able to read its own expiry and the member's name and email, from the origin it was issued for only, so the SDK can use it like a sign-in token. The answer SHALL NOT include anything about the request.

#### Scenario: Details
- **WHEN** the SDK asks for its token's details from the right origin
- **THEN** it receives the expiry and the member's name and email, and no request data

#### Scenario: Wrong origin
- **WHEN** the same call comes from another origin
- **THEN** it is rejected with 403

### Requirement: Preview mode in the SDK
When the SDK was started by a preview link, it SHALL be on for that tab only and SHALL NOT enable Nooted on the device. It SHALL use the preview token in place of signing in, SHALL show the floating button (see `sdk-triggers`), and the report window SHALL say that the report is added to the request being reviewed in Nooted. When the token is rejected as expired or ended, the SDK SHALL forget it and tell the person to open the preview again from Nooted.

#### Scenario: Tab only
- **WHEN** a preview link is opened and the tab is closed
- **THEN** a later visit to the same site in another tab does not load Nooted

#### Scenario: No sign-in
- **WHEN** a member opens the report window in a preview
- **THEN** no sign-in is asked for and the report can be sent

#### Scenario: Expired link
- **WHEN** the token has expired and the person sends a report
- **THEN** the report window says the link has expired and to open the preview again from Nooted

### Requirement: Preview link in the console
The request page SHALL offer **Open preview and leave feedback** whenever the request has an https preview URL and is New, In progress or Approved. Pressing it SHALL open the preview in a new tab with a fresh token, without sending the Nooted page to the preview as its opener. While the preview's status is `connecting` the button SHALL be disabled with a note that the preview is still connecting. When the preview is ready and the button is offered, the page SHALL show the button without the plain preview link; the plain link (which does not carry a token) SHALL be shown, with a short reason, whenever the preview is not fully ready (connecting, not responding or unknown), the button is not offered, or issuing the token failed.

#### Scenario: Open
- **WHEN** a member presses the button
- **THEN** a new tab opens on the preview with the token in its address, and the preview then removes it from the address bar

#### Scenario: Request finished
- **WHEN** the request is Done or Dismissed
- **THEN** the button is not offered

#### Scenario: Still connecting
- **WHEN** the preview shows "Connecting…"
- **THEN** the button is disabled until the status is ready or not responding
