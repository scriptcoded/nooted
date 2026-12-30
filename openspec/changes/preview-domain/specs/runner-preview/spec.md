# Spec Delta

## MODIFIED Requirements

### Requirement: Quick tunnel and preview URL
When no preview domain is configured (see `runner-preview-domain`), after readiness the runner SHALL start `cloudflared tunnel --url` for the slot's port, read the public `https://*.trycloudflare.com` URL from its output and set it as the request's preview URL at once with status `connecting`, since a quick tunnel only answers some time after it prints its address. With or without a preview domain, it SHALL then poll the address and set status `ready` when it answers, or `unreachable` if it has not answered after 90 seconds. After `unreachable` it SHALL keep checking at a slower pace while the preview runs and set `ready` when the address answers. If a quick tunnel exits it SHALL be restarted and the new address published the same way; a status for an old address SHALL never be set on a newer one.

#### Scenario: Preview link
- **WHEN** the tunnel is up
- **THEN** the request page in Nooted shows the public link

#### Scenario: Not connected yet
- **WHEN** the tunnel has printed its address but Cloudflare still answers that the tunnel is not connected
- **THEN** the request page shows the link with "Connecting…", and "Ready" once the address answers

#### Scenario: Never answers
- **WHEN** the address has not answered after 90 seconds
- **THEN** the link stays and is marked "Not responding"

#### Scenario: Answers late
- **WHEN** an address marked "Not responding" starts to answer
- **THEN** it is marked "Ready" without anyone doing anything

#### Scenario: Tunnel dies
- **WHEN** the cloudflared process of a quick tunnel exits during review
- **THEN** it is restarted and the preview URL is updated to the new address
