# Spec Delta

## MODIFIED Requirements

### Requirement: Discovery
The system SHALL publish OAuth protected resource metadata for `/mcp` (RFC 9728) naming Nooted as its authorization server, and authorization server metadata (RFC 8414) listing the authorization, token, registration and revocation endpoints, the `authorization_code` and `refresh_token` grants, PKCE method `S256`, and the scopes `feedback.read`, `feedback.write` and `feedback.collaborate`.

#### Scenario: Client discovers the server
- **WHEN** an MCP client receives a 401 from `/mcp` and follows the `resource_metadata` URL
- **THEN** it finds the authorization server and, from its metadata, all endpoints it needs

## ADDED Requirements

### Requirement: Collaborate scope is opt-in
The scope `feedback.collaborate` SHALL allow commenting, uploading attachments and setting preview URLs. It SHALL be granted only when the client asks for it explicitly in the `scope` parameter. A request without a `scope` parameter SHALL keep receiving `feedback.read` and `feedback.write` only. `feedback.write` SHALL NOT imply it.

#### Scenario: Client asks for collaborate
- **WHEN** a client requests `scope=feedback.read feedback.collaborate` and the user approves
- **THEN** the issued tokens carry exactly those scopes

#### Scenario: No scope requested
- **WHEN** a client starts authorization without a `scope` parameter
- **THEN** the grant has `feedback.read` and `feedback.write`, not `feedback.collaborate`

### Requirement: Consent names collaboration
The consent page and the Connected agents page SHALL describe `feedback.collaborate` plainly, as permission to comment on requests, attach images and link previews as the user, and SHALL say it cannot approve or release anything.

#### Scenario: Consent copy
- **WHEN** a client requesting `feedback.collaborate` reaches the consent page
- **THEN** the page lists commenting, attaching images and linking previews, and states that approving is not included
