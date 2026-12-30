# Spec Delta

## Purpose
Describes how the runner publishes previews on a domain the user owns, so a preview has a private, hard-to-guess address that works as soon as its dev server does.

## ADDED Requirements

### Requirement: Preview domain configuration
The runner's global config MAY contain `previewDomain` with `domain` (a bare host name) and `credentialsFile` (the absolute path of a named Cloudflare tunnel's credentials). An invalid domain, or a credentials file that is missing or unusable, SHALL stop startup with a message naming the field. A repo's own settings SHALL NOT be able to set or change it. The credentials' secret SHALL never be logged, and neither the secret nor the file's path SHALL be passed to agents or preview commands.

#### Scenario: Not configured
- **WHEN** the config has no `previewDomain`
- **THEN** previews use quick tunnels

#### Scenario: Missing credentials
- **WHEN** `credentialsFile` does not exist
- **THEN** the runner does not start and names `previewDomain.credentialsFile`

### Requirement: Unguessable address per request
With a preview domain, each request's preview address SHALL be `https://nooted-<random>.<domain>`, where the random part encodes at least 128 bits from a cryptographically secure source and reveals nothing about the project or request. The address SHALL stay the same while the request is tracked, including after a restart of the dev server, the tunnel or the runner. It SHALL stop working when the preview stops, and SHALL NOT be given to another request.

#### Scenario: Two requests
- **WHEN** two requests have previews
- **THEN** each has its own address, and neither can be derived from the other or from the request

#### Scenario: Runner restart
- **WHEN** the runner restarts while a request is in review
- **THEN** its preview returns at the same address

#### Scenario: Request finished
- **WHEN** a request is released or dismissed
- **THEN** its address answers with the "no preview here" page

### Requirement: Routing
The runner SHALL pass requests for a live preview's address to that preview's dev server only, including WebSocket connections and streamed bodies, with the public host name and the original path unchanged. Every other host name SHALL get the same 404 page, which SHALL NOT tell whether the address ever existed. All answers SHALL ask search engines not to index them, and SHALL keep Cloudflare from caching them. The router SHALL accept connections only from the machine it runs on.

#### Scenario: Game connection
- **WHEN** a page on a preview opens a WebSocket to its own address
- **THEN** it is connected to that preview's dev server

#### Scenario: Style sheet changed
- **WHEN** the agent changes a style sheet that was already opened at the preview's address
- **THEN** loading the page again shows the new version

#### Scenario: Unknown address
- **WHEN** someone opens another name under the domain
- **THEN** they get the 404 page and no dev server is contacted

#### Scenario: Dev server down
- **WHEN** a preview's dev server does not accept the connection
- **THEN** the visitor gets a short 502 page and other previews are unaffected

### Requirement: One shared tunnel
All previews SHALL share one tunnel, kept running while the runner runs and restarted if it exits. Starting or stopping a preview SHALL NOT restart it or interrupt other previews. A request's address SHALL be published with status `connecting` and become `ready` when it answers from the public side.

#### Scenario: Second preview starts
- **WHEN** a second preview starts while the first is in use
- **THEN** the first one's connections stay open

#### Scenario: Earlier runner was killed
- **WHEN** the runner starts and the tunnel process of an earlier, killed runner still runs
- **THEN** that process is stopped, and no other process is

#### Scenario: Tunnel exits
- **WHEN** the tunnel process exits
- **THEN** it is restarted and every preview keeps its address

### Requirement: Host name known to the app
With a preview domain, a request's preview commands SHALL get `NOOTED_PREVIEW_HOST`, the host name of its address. With quick tunnels, whose name is not known in advance, the variable SHALL be absent.

#### Scenario: Host allowlist
- **WHEN** a dev server allows only the host in `NOOTED_PREVIEW_HOST`
- **THEN** its preview opens at its public address

### Requirement: Domain check
At startup the runner SHALL check that an unused address under the domain reaches this runner from the public side, and warn when it does not, saying whether the name does not resolve, the tunnel is not connected, or something else answered. A failed check SHALL NOT stop the runner or make it switch to quick tunnels. `doctor` SHALL report the same check.

#### Scenario: No wildcard record
- **WHEN** the domain has no wildcard record
- **THEN** the runner warns that `*.<domain>` does not resolve and how to add the record

#### Scenario: Another runner uses the tunnel
- **WHEN** the check is answered by a different runner
- **THEN** the warning says another runner is connected to the same tunnel
