# Spec Delta

## Purpose

Defines how the runner runs as a container: what the image holds, what it keeps between containers, how it is kept single, stopped and checked, and what it is isolated from.

## ADDED Requirements

### Requirement: Image contents
The runner image SHALL contain what `run` needs (the runner, Claude Code, git, worktrunk, cloudflared and Chromium for screenshots) and Node 26 with npm and pnpm, a C/C++ toolchain, and the system libraries and fonts Chromium needs, so a Node repo can install, test and preview with browser tests. Tool versions SHALL be fixed at build time and SHALL NOT update themselves.

#### Scenario: Preflight
- **WHEN** a container from the image starts `run` with a valid config
- **THEN** no required program is reported missing

#### Scenario: Screenshots without configuration
- **WHEN** the config names no `chromiumPath` and the agent takes a screenshot
- **THEN** the picture is taken with the image's Chromium

#### Scenario: Repo with browser tests
- **WHEN** a repo's commands download the browser version its own test tool wants and run a test with it
- **THEN** the test runs, and the download is still there in the next container

### Requirement: One data volume
The runner SHALL run as a non-root user with every Linux capability dropped, no privilege escalation and a read-only root filesystem, given a writable volume at `/data` and a writable `/tmp`. Clones, worktrees, state, logs, sign-ins, agent sessions, git settings and package caches SHALL be under `/data`. The container SHALL need no published ports.

#### Scenario: New container, same volume
- **WHEN** the container is removed and a new one is started on the same volume while a request is in review
- **THEN** it stays signed in, resumes the request's agent session and brings its preview back

#### Scenario: Restricted container
- **WHEN** the container runs with a read-only root filesystem, all capabilities dropped and no new privileges
- **THEN** a request can be taken from triage to release

### Requirement: Credentials
The image SHALL contain no credentials. A person SHALL be able to sign the container in to Claude and to each Nooted origin with no browser inside it, and to give git a token and an identity. The sign-ins and the token SHALL survive a new container. The tunnel credentials file and the config SHALL work mounted read-only.

#### Scenario: Sign in to Nooted
- **WHEN** a person runs `login` in the container, approves in their own browser and pastes the address they were sent to
- **THEN** later containers on the same volume use that sign-in

#### Scenario: Long-lived Claude token
- **WHEN** the container is given `CLAUDE_CODE_OAUTH_TOKEN` and was never signed in
- **THEN** agent turns run

### Requirement: One runner
The image SHALL NOT start `run` while another runner started from the image holds the same volume on the same host. It SHALL say so and exit with a failure. The lock SHALL be released when that runner ends, however it ends. Other commands SHALL work while a runner holds it. The guide SHALL state that runners with different volumes are not detected.

#### Scenario: Second container
- **WHEN** a runner container is running and a second one is started with `run` on the same volume
- **THEN** the second exits saying a runner is already running, and touches nothing

#### Scenario: After a kill
- **WHEN** a runner container is killed outright and a new one is started
- **THEN** it starts

### Requirement: Stop and recovery
A stop signal to the container SHALL stop the runner in an orderly way: agent turns and preview processes end and the state is saved. No process SHALL outlive the container or stay as a zombie in it. A container that is killed SHALL recover on the next start as a killed runner does on a workstation.

#### Scenario: Stop during a turn
- **WHEN** the container is stopped while an agent is implementing
- **THEN** it exits within the stop timeout, the request is not marked as failed, and the next start continues it

#### Scenario: Kill during release tests
- **WHEN** the container is killed while release tests run
- **THEN** the next start releases or sets the request back without a person repairing the volume

### Requirement: Health
The runner SHALL record each completed polling pass, and the image's health check SHALL fail when the last one is older than two minutes. An unreachable Nooted server or a missing sign-in SHALL NOT by itself fail the check. The check SHALL allow 15 minutes at start for first clones.

#### Scenario: Running
- **WHEN** the runner polls normally
- **THEN** the container is reported healthy

#### Scenario: Loop stopped
- **WHEN** the runner process is suspended for more than two minutes
- **THEN** the container is reported unhealthy

### Requirement: Published image
The workflow that publishes the server image SHALL also build the runner image for linux/amd64 and push it as `ghcr.io/<owner>/nooted-runner` with the same tag rules. On pull requests it SHALL build without pushing.

#### Scenario: Push to main
- **WHEN** a commit on `main` passes the checks
- **THEN** both images are pushed with the commit's tag

### Requirement: Deployment guide
The guide SHALL give the commands to run the container on a workstation and to move over from a host runner, list what the container protects and what it does not, and state the requirements for Kubernetes: one instance, its volume, stop time, probes, security context, secrets, network and resources.

#### Scenario: Following the guide
- **WHEN** a person follows the guide on a workstation with an empty volume
- **THEN** they end with a runner that has handled one request through to release
