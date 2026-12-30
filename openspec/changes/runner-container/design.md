# Design

## Context

See `proposal.md` for why. What shapes the approach:

- `run` needs `claude`, `git`, `wt` and `cloudflared` on PATH (`cli.ts`), Chromium for screenshots, and `ps` for leftover tunnels (`tunnel.ts`). It uses no `gh`, and the agent is denied it.
- The runner's files follow `HOME` and `XDG_*` (`config.ts`). Worktrees of managed clones are under the state folder.
- `run` stops on SIGINT and SIGTERM. State is written atomically, and recovery restarts previews and settles interrupted merges. Nothing stops a second runner.
- The agent's environment is scrubbed (`agentEnv`). Preview, install and test commands get the runner's whole environment (`commandEnv`).
- `login` accepts a pasted redirect URL, so it needs no browser or port in the container.
- The runner passes no sandbox settings to Claude Code. Its limits are `--tools`, permission rules and the scrubbed environment.

## Goals / Non-Goals

**Goals:** the runner reaches only its own data; it behaves as on a workstation otherwise; the image needs no privileges, so it can run under a restrictive Kubernetes policy.

**Non-Goals:** a boundary between the agent and the runner inside the container; see Security.

## Decisions

**Its own image**, `apps/runner/Dockerfile`, built from the repo root. Base `node:26-trixie-slim`: worktrunk needs git 2.43 or newer, and bookworm has 2.39 with no backport. Added: `git`, `openssh-client`, `ca-certificates`, `curl`, `procps`, `util-linux`, `tini`, `build-essential`, `python3`; `corepack` for pnpm, whose version and native program are put under `/opt/corepack` at build and copied into the volume's cache by the start script, so it needs no download and repos can still use other versions; Claude Code from npm with `DISABLE_AUTOUPDATER=1`; the `worktrunk` and `cloudflared` release binaries with checked SHA-256; Chromium headless shell matching the runner's `playwright-core`, checked at build as the server image does. The runner is installed with production dependencies only and runs its `.ts` files. Versions are build arguments.

**Toolchains are Node only.** It covers Bung (Node 24 or later, npm, no database or other service). Another repo's needs go into an image built `FROM` this one; the guide says so.

**The repo's browsers are its own.** The image's Chromium is at a fixed path under `/opt`, given by `NOOTED_CHROMIUM_PATH`, which the runner uses when the config has no `chromiumPath`. `PLAYWRIGHT_BROWSERS_PATH` stays unset, so a repo's tool downloads its version to `/data/.cache` in its `install` or `setup` command. On Node 26 that download hangs in Playwright 1.59 and older, so a repo needs 1.60 or newer. Sharing one folder was rejected: the root filesystem is read-only, and Playwright removes versions it thinks unused. The system libraries are installed in the image, since a repo cannot install them.

**One volume, `HOME=/data`.** `/data` is also the home of the `node` user in `/etc/passwd`, since ssh looks for keys there and not in `HOME`. `CLAUDE_CONFIG_DIR=/data/.claude` holds the Claude sign-in and the session files that `--resume` needs. Nooted tokens and the config follow XDG under `/data/.config`, state, clones and logs under `/data/.local/state`, and git reads `/data/.gitconfig`. Several volumes were rejected: nothing in them has a different lifetime worth managing.

**Claude sign-in: `claude auth login` once, in the container.** Its credential is a file under `CLAUDE_CONFIG_DIR`. `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` (valid one year) also works and is documented second; `ANTHROPIC_API_KEY` works too. Stored sign-ins end after a while; the guide gives `claude auth status --text` to see when.

**Git: an HTTPS token in a file.** A fine-grained token for only the watched repos, with read and write access to contents, used through `git config credential.helper "store --file …"`, plus `user.name` and `user.email`. The file is on the volume or a mounted secret. An SSH deploy key in `/data/.ssh` works through git's own setup. Git tokens in environment variables are not documented, because preview code gets those.

**The config is mounted read-only** at `/data/.config/nooted-runner/config.json`, so agent code cannot add an origin or repo. Repos are given by address. The tunnel credentials file is mounted read-only and named in the config.

**No Claude Code sandbox.** Its documentation says Bash sandboxing is not a security boundary and points to a container for that. It also would not cover dev servers or tests, and inside a container it needs privileges or a weaker mode. The container is the boundary; it needs nothing from the host for this. Chromium runs without its own sandbox, as today.

**The lock is `flock` in the start script**, on `/data/runner.lock`, only for `run`, with `exec` so that the runner itself holds it. The kernel releases it on any death, so there is no stale file to judge. A lock file with a pid was rejected: pids repeat across containers. A lease on the Nooted server would also catch a host runner next to a container one; it is a larger change and left out.

**`tini` is PID 1.** Dev servers and agent turns leave children that someone must reap, and Kubernetes has no `--init`.

**Stop timeout 60 seconds** (`--stop-timeout`, `terminationGracePeriodSeconds`). Previews are stopped one after another, up to 5 s each, and a release under way is waited for. When that takes too long the kill is safe: recovery handles it.

**Health is a heartbeat file.** The loop touches `<stateDir>/heartbeat` after each pass; the image's `HEALTHCHECK` and a Kubernetes exec probe compare its age with 120 s. An HTTP endpoint was rejected: the runner has no other reason to listen. Passes do not wait for agent turns, so long turns stay healthy.

## Security

Compared with a runner on a workstation account:

**Better.** Agent, preview and test code cannot reach the person's home folder, SSH keys, browser data, `gh` sign-in, other repos, Windows drives under WSL or the Docker socket, none of which are mounted. It cannot change the runner or the tools, which are on a read-only filesystem. The git token and Claude sign-in are made for this and can be withdrawn alone.

**The same.** Agent, preview and test code run as the same user as the runner. On purpose or by being manipulated, they can read the Claude sign-in, the git token, the Nooted tokens, the tunnel credentials and, through `/proc`, the runner's environment. With the git token they can push to the default branch without an approval; with the Nooted tokens they can act with the runner's three scopes. They can change files on the volume (git, Claude and worktrunk settings, caches), so harm can stay after a restart. They can reach any address on the internet and send data there. Preview code is public through its tunnel. Removing the Claude variables from preview commands stops accidental leaks only.

**Changed.** The agent no longer loads the person's own Claude settings, plugins or memory.

A real boundary needs a second user or container for agent-run code. That is a separate change.

## Kubernetes requirements

- One instance: a StatefulSet with `replicas: 1` (at most one pod per identity), and a `ReadWriteOncePod` volume where the CSI driver supports it. Never force-delete the pod while its node may still run it.
- Volume: local or block storage, not NFS, for the lock; 30 GiB or more.
- `terminationGracePeriodSeconds: 60`. Startup probe allowing 15 minutes, then an exec liveness probe on the heartbeat. No Service.
- `runAsNonRoot`, `fsGroup` 1000, `readOnlyRootFilesystem`, all capabilities dropped, no privilege escalation, `/tmp` as an `emptyDir` that allows running programs, `automountServiceAccountToken: false`.
- Network: outgoing only. A NetworkPolicy should block the cluster's other services and the home network, except the Nooted server and DNS.
- Secrets mounted as files. Claude and Nooted sign-ins must be on the volume, since they are refreshed.
- Memory: 4 GiB request, 8 GiB limit with `maxActive: 2`.

## Risks / Trade-offs

- [A runner on the host and one in the container work on the same requests, and share the named tunnel] → the lock cannot see it. The guide's moving steps stop the host runner first.
- [Unpushed work in host worktrees is not in the container] → move over when no request is under way; older requests are taken up with `adopt`.
- [Image pins Claude Code; a new model may need a newer one] → rebuild with a new version argument.
- [The image is large] → accepted, as for the server image.
- [Running out of memory kills the runner] → recovery handles it; the guide gives the sizes.
- [Unverified: that a container on the workstation reaches a Nooted server on the tailnet from WSL; that `claude auth login` completes by pasted code in a container; that Claude's usage figures, which `usage-limits` reads, are available with a `setup-token`] → tasks 4.2 and 4.3 check them.

## Open Questions

None.
