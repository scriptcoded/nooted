# Spec Delta

## MODIFIED Requirements

### Requirement: Preview URL
An item SHALL have an optional preview URL, set and cleared by agents with the `feedback.collaborate` scope. It SHALL be an `https` URL of at most 2048 characters. The console SHALL link it, with its host, in a new tab without a referrer. A status set with the URL SHALL become the preview state (see `preview-status`): `connecting` is Starting, `ready` is Running, `unreachable` is Crashed. Changing only the status SHALL NOT change the activity time or withdraw an approval.

#### Scenario: Agent sets a preview
- **WHEN** an agent sets `https://abc.trycloudflare.com` as an item's preview URL
- **THEN** the item page shows a link to it

#### Scenario: Connecting
- **WHEN** an agent sets a preview URL with status `connecting` and later `ready` for the same URL
- **THEN** the item page shows Starting, then Running, without a reload, and an approval is not withdrawn by the second call

#### Scenario: Unsafe URL
- **WHEN** an agent sets a preview URL that is `javascript:`, `http:` or `data:`
- **THEN** it is rejected and the previous value is kept

#### Scenario: Clear
- **WHEN** an agent clears the preview URL
- **THEN** the item shows no preview link
