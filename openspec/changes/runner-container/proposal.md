# Proposal

## Why

The runner runs on a person's own account on a workstation. The code its agent writes, and the dev servers and tests that run it, can read everything that account can. The runner is also meant to move to the home Kubernetes cluster, so that it works when the workstation is off. Both need a container image.

## What Changes

- A second image, `nooted-runner`, built and published next to the server image. It contains the runner, Claude Code, git, worktrunk, cloudflared, Chromium with its libraries, Node 26 with npm and pnpm, and a C/C++ toolchain, all at fixed versions.
- Everything the runner keeps is on one volume, `/data`: repo clones and worktrees, state, logs, the Claude and Nooted sign-ins, git settings and package caches. The rest of the filesystem can be read-only.
- Signing in to Claude and Nooted, and giving git a token, are done once from the container.
- A second runner on the same volume refuses to start.
- Stopping is orderly, a killed container recovers on the next start, and a health check says whether the runner's loop is alive.
- Preview, install and test commands no longer get the runner's Claude credentials, in a container or not.
- A guide, `docs/runner-container.md`: running it on a workstation, moving over, what the container does and does not protect, and what a Kubernetes deployment must do.

The result to verify is the container on a workstation. For Kubernetes this change states requirements only; the repo has no manifests and none are added.

Out of scope: manifests and Helm charts, running the agent as a separate user from the runner, limiting outgoing traffic, arm64, the `init` command in the container, `gh`, a lock that stops two runners with different volumes, and moving requests under way from a workstation to the container.

## Capabilities

### New Capabilities

- `runner-container`: the runner as a container: contents, data, sign-in, isolation, single instance, stopping, health and publishing.

### Modified Capabilities

- `runner-preview`: preview commands get no Claude credentials.

## Impact

- New: `apps/runner/Dockerfile`, a start script, `docs/runner-container.md`. `.github/workflows/image.yml` builds the second image. `README.md`: a link.
- `apps/runner`: `commandEnv` (`procs.ts`), a default for `chromiumPath`, a heartbeat file written by the loop.
- No server, console or SDK change. No new npm dependency.
- Builds on `runner-managed-clones` (repos by address) and `preview-domain` (named tunnel); both are archived first, as is `production-image`, whose workflow this extends.
