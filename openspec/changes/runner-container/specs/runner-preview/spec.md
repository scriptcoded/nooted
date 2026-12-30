# Spec Delta

## ADDED Requirements

### Requirement: Preview commands get no Claude credentials
The environment of checks, install, setup, the dev server, tests and teardown SHALL NOT contain the runner's `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`. A value that the preview manifest sets itself SHALL still be passed.

#### Scenario: Token in the runner's environment
- **WHEN** the runner was started with `CLAUDE_CODE_OAUTH_TOKEN` and a dev server prints its environment
- **THEN** the token is not there, and agent turns still use it

#### Scenario: Key from the manifest
- **WHEN** the preview manifest's `env` sets `ANTHROPIC_API_KEY`
- **THEN** the dev server gets that value
