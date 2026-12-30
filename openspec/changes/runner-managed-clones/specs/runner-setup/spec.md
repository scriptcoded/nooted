# Spec Delta

## MODIFIED Requirements

### Requirement: Runner configuration
The runner SHALL read a global config file at `~/.config/nooted-runner/config.json` (overridable with `--config`) naming the repos to watch (`repos`, each an absolute path or a git address), the trusted Nooted origins (`origins`), limits and timeouts, the preview port range, and a ceiling on per-request cost. For compatibility a config with a single `url` and a `projects` list of Nooted project id, repo path and optional settings SHALL still be accepted. Unknown keys, relative repo paths and addresses that contain a password or token SHALL be rejected at startup with a message naming the problem.

#### Scenario: Valid config
- **WHEN** the config lists one repo that is an existing git repository and its trusted origin
- **THEN** the runner starts and polls that project

#### Scenario: Git address
- **WHEN** the config lists `https://github.com/acme/shop.git`
- **THEN** the config is accepted and the repo is handled as described in `runner-managed-clones`

#### Scenario: Password in an address
- **WHEN** an address contains a password or token
- **THEN** the runner refuses to start, and the message does not repeat the secret

#### Scenario: Bad repo path
- **WHEN** a configured repo path is not an existing git repository
- **THEN** the runner refuses to start and names the repo and path

#### Scenario: Old-style config
- **WHEN** the config has a single `url` and a `projects` list as before
- **THEN** it works unchanged, with that `url` as the trusted origin
