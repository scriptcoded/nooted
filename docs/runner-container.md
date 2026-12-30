# Running the runner in a container

The `nooted-runner` image holds the [agent runner](../README.md#agent-runner) and everything it needs. In a container the agent, the dev servers and the tests can reach the runner's own data and nothing else of yours. Read [Security](#security) for what that does and does not protect.

The commands are for bash or zsh on a workstation with Docker. A command marked **(needs your sign-in)** could not be run as written while this guide was checked, because it needs your own account. **(not run)** marks other commands that were not run, with the reason.

## What is in the image

The runner, Claude Code, git, worktrunk, cloudflared, Chromium (headless shell) for screenshots, Node 26 with npm and pnpm, Python 3 and a C/C++ toolchain, on Debian 13. All versions are fixed at build time and nothing updates itself; to change one, rebuild with its build argument (see the top of [`apps/runner/Dockerfile`](../apps/runner/Dockerfile)). It is linux/amd64 only and about 1.8 GB.

## Build or pull

From a checkout of this repository:

```sh
docker build -f apps/runner/Dockerfile -t nooted-runner .
```

Or pull the image that the `Image` workflow publishes, with the same tags as the server image (see [Image and tags](deploy.md#image-and-tags)). **(not run: nothing has been published yet)**

```sh
docker pull ghcr.io/<owner>/nooted-runner:main
```

## Set up the shell

The rest of this guide uses these. If you pulled, set `IMAGE` to the name you pulled.

```sh
IMAGE=nooted-runner
NAME=nooted-runner
VOLUME=nooted-runner-data
FILES=$HOME/nooted-runner
mkdir -p "$FILES"
OPTS=(--read-only --cap-drop=ALL --security-opt no-new-privileges --tmpfs /tmp:exec,mode=1777
  -v "$VOLUME:/data" -v "$FILES/config.json:/data/.config/nooted-runner/config.json:ro")
nr() { docker run --rm -it "${OPTS[@]}" "$IMAGE" "$@"; }
```

`nr` runs one command in a throwaway container on the same volume: `claude`, `git` and `sh` run as themselves, and anything else is a `nooted-runner` command. It works while the runner is running.

## Config

Write the config on your machine. The container gets it read-only, so code that the agent writes cannot add a repo or a Nooted server to it.

```sh
cat > "$FILES/config.json" <<'EOF'
{
  "repos": ["https://github.com/OWNER/REPO.git"],
  "origins": ["https://nooted.example.com"]
}
EOF
```

Replace `OWNER/REPO` and the origin. The other settings are in [Configuration](../README.md#configuration), with these differences:

- List repos by address. A path on your machine does not exist in the container.
- Leave out `stateDir` and `logDir`. The health check expects the default.
- Leave out `chromiumPath`. The image has its own Chromium.

The file must be readable by uid 1000. On Linux, if your own uid is another, `chmod 644 "$FILES/config.json"`.

### Preview domain

For a [preview domain](../README.md#preview-domain), copy the tunnel's credentials file to `$FILES/tunnel.json`, mount it, and name the path inside the container in the config:

```sh
OPTS+=(-v "$FILES/tunnel.json:/data/tunnel.json:ro")
```

```json
"previewDomain": { "domain": "example.com", "credentialsFile": "/data/tunnel.json" }
```

`cloudflared tunnel create` writes the file readable by its owner only, so uid 1000 must own your copy.

## Sign in

Each sign-in is done once and stays on the volume.

### Claude

**(needs your sign-in)** Open the printed address in your own browser and paste the code back.

```sh
nr claude auth login
```

Stored sign-ins end after a while. This shows whether the container is still signed in:

```sh
nr claude auth status --text
```

Instead of signing in you can pass a token that is valid for one year, made with `claude setup-token` **(needs your sign-in)**. Put it in the environment of the shell, then add it to `OPTS`:

```sh
read -rs CLAUDE_CODE_OAUTH_TOKEN && export CLAUDE_CODE_OAUTH_TOKEN
OPTS+=(-e CLAUDE_CODE_OAUTH_TOKEN)
```

`ANTHROPIC_API_KEY` works the same way and bills the API. Preview, install and test commands get neither variable. Docker keeps both in the container's settings, where `docker inspect` shows them.

### OpenCode Go

For projects set to [OpenCode Go](../README.md#provider-opencode-go-or-claude), which is the default. **(needs your key)** It is asked for and kept on the volume, not in the container's settings:

```sh
nr go-key
```

Without it those projects run on Claude.

### Nooted

**(needs your sign-in)** Run it once per origin. It prints an address to open in your own browser. After you choose **Allow**, the browser fails to open a `127.0.0.1` page; copy that page's whole address from the address bar and paste it into the terminal.

```sh
nr login https://nooted.example.com
```

## Git access

Give git a name, an email address and a token. Make a [fine-grained token](https://github.com/settings/personal-access-tokens) **limited to the one repository** the runner works on, with **Contents: read and write** and nothing else, and give it an expiry date. Read [what that token can do](#the-git-token) before you do.

```sh
nr git config --global user.name "Nooted runner"
nr git config --global user.email "runner@example.com"
nr git config --global credential.helper "store --file /data/.git-credentials"
nr sh -c 'umask 077; printf "Token: "; stty -echo; read -r token; stty echo; echo
  printf "https://x-access-token:%s@github.com\n" "$token" > /data/.git-credentials'
```

Check it against your repository. **(needs your sign-in)**

```sh
nr git ls-remote https://github.com/OWNER/REPO.git HEAD
```

Do not give git its token in an environment variable: the commands of a preview get the runner's environment.

An SSH deploy key with write access works too, with a `git@github.com:OWNER/REPO.git` address in the config. Make the key, add the printed public key to the repository on GitHub, and compare the host key that you record with [GitHub's fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints):

```sh
nr sh -c 'mkdir -p -m 700 /data/.ssh && ssh-keygen -t ed25519 -N "" -f /data/.ssh/id_ed25519 && cat /data/.ssh/id_ed25519.pub'
nr sh -c 'ssh-keyscan -t ed25519 github.com >> /data/.ssh/known_hosts && ssh-keygen -lf /data/.ssh/known_hosts'
```

## Run

```sh
docker run -d --name "$NAME" --restart unless-stopped --stop-timeout 60 --memory 8g "${OPTS[@]}" "$IMAGE"
```

No ports are published: the runner only makes outgoing connections. Sign in first; a runner with projects and no usable Nooted sign-in stops with an error and is restarted again and again.

```sh
docker logs -f "$NAME"
docker inspect -f '{{.State.Health.Status}}' "$NAME"
docker exec "$NAME" nooted-runner status
```

`doctor` checks a request's preview. It was run only with no request tracked, since a request needs your sign-in.

```sh
docker exec "$NAME" nooted-runner doctor
```

The health check fails when the last completed polling pass is more than two minutes old. An unreachable Nooted server does not fail it. The first 15 minutes are allowed for the first clones.

Only one runner can use a volume: a second `run` says that a runner is already running and exits. **Runners with different volumes, or one on your machine and one in a container, are not detected.** They would work on the same requests.

To stop, and to replace the container after a rebuild or a pull:

```sh
docker stop "$NAME"
docker rm "$NAME"
```

The stop ends agent turns and previews and saves the state. A killed container recovers on the next start like a killed runner does. The volume keeps the sign-ins, clones, sessions and caches; `docker volume rm "$VOLUME"` deletes them all, along with any work that was not pushed.

## Moving from a runner on your machine

1. Finish what is under way. Work that is not pushed stays in worktrees on your machine and does not move.
2. Stop the runner on your machine (Ctrl-C) and keep it stopped.
3. Copy your config to `$FILES/config.json` and change it as in [Config](#config): addresses instead of paths, no `stateDir`, `logDir` or `chromiumPath`.
4. [Sign in](#sign-in), [give git access](#git-access) and [run](#run).
5. Take up older requests that are still open, one at a time. **(not run: it needs your sign-in and a request)**

```sh
docker exec "$NAME" nooted-runner adopt <item-id>
```

## What a repo's commands get

- **Node only.** A repo that needs other programs or libraries needs an image built on this one:

```sh
mkdir -p "$FILES/image"
cat > "$FILES/image/Dockerfile" <<'EOF'
FROM nooted-runner
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER node
EOF
docker build -t nooted-runner-extended "$FILES/image"
```

- **pnpm** is the version in the image, unless the repo's `packageManager` names another, which is then downloaded.
- **Its own browsers.** A repo's test tool downloads the browser it wants to `/data/.cache`, in its `install` or `setup` command, and it stays there. The image has the system libraries for Chromium only, not for Firefox or WebKit.
- **Playwright 1.60 or newer.** On Node 26, `playwright install` of 1.57 and 1.59 hung while unpacking the browser; 1.60 and 1.61 worked.
- **A read-only filesystem**, apart from `/data` and `/tmp`.

## Security

Compared with a runner on your own account:

**Better.** Agent, preview and test code cannot reach your home folder, SSH keys, browser data, `gh` sign-in, other repos, Windows drives under WSL or the Docker socket, none of which are mounted. It cannot change the runner or the tools, which are on a read-only filesystem. The git token and the Claude sign-in are made for this and can be withdrawn on their own.

**The same.** Agent, preview and test code run as the same user as the runner. On purpose or by being manipulated, they can read the Claude sign-in, the OpenCode Go key, the git token, the Nooted tokens, the tunnel credentials and, through `/proc`, the runner's environment. With the git token they can push to the default branch without an approval; with the Nooted tokens they can act with the runner's three scopes. They can change files on the volume (git, Claude and worktrunk settings, caches), so harm can stay after a restart. They can reach any address on the internet, and on your own network, and send data there. Preview code is public through its tunnel. Keeping the Claude variables out of preview commands stops accidental leaks only.

**Changed.** The agent no longer loads your own Claude settings, plugins or memory.

The container is not a boundary between the agent and the runner. Running agent code as a separate user, and limiting network access, come in a later change, before the runner is moved to Kubernetes.

### The git token

Limit it to one repository. Know what **Contents: read and write** includes, by GitHub's [list of permissions for fine-grained tokens](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) (read December 2026):

- **It can publish releases.** Creating, editing and deleting releases, and uploading their assets, come with this permission; there is no separate one for releases. Creating a release for a new tag creates the tag. The **Workflows** permission is needed in addition only when the released commit adds or changes files under `.github/workflows/`.
- So **if publishing a release deploys your app to production, this token can deploy to production**, without any approval in Nooted.
- It can also push branches and tags, merge pull requests and send `repository_dispatch` events, which can start workflows.

Leaving Workflows out stops the token from changing workflows, not from setting off the ones you have. To keep production out of reach, put a check on GitHub's side that the token cannot pass by itself, for example required reviewers on the deployment environment, and protect the default branch and the release tags with rulesets that you, the token's owner, cannot bypass. Which of these fit depends on your repository and plan; none were tried here.

## Kubernetes requirements

The repository has no manifests. A deployment must do this:

- **One instance:** a StatefulSet with `replicas: 1`, and a `ReadWriteOncePod` volume where the CSI driver supports it. Never force-delete the pod while its node may still run it.
- **Volume** at `/data`: local or block storage, not NFS, because of the lock; 30 GiB or more.
- **Stop time:** `terminationGracePeriodSeconds: 60`.
- **Probes:** the image's health check is ignored by Kubernetes. Use a startup probe that allows 15 minutes, then a liveness probe, both running the command below. No Service.
- **Security context:** `runAsNonRoot`, `runAsUser: 1000`, `fsGroup: 1000`, `readOnlyRootFilesystem`, all capabilities dropped, no privilege escalation, `/tmp` as an `emptyDir` that allows running programs, `automountServiceAccountToken: false`.
- **Network:** outgoing only. A NetworkPolicy should block the cluster's other services and the home network, except the Nooted server and DNS.
- **Secrets** (tunnel credentials, git token or deploy key) mounted as files. The Claude and Nooted sign-ins must be on the volume, because they are refreshed.
- **Resources:** 4 GiB memory request, 8 GiB limit with `maxActive: 2`.
- **Folders:** a new volume does not get the image's folders, and the parents of a file mounted into `/data` may be created owned by root. Check that uid 1000 can write `/data/.config/nooted-runner`; an init container can create it first. **(not tried on a cluster)**

The probe command:

```sh
sh -c 't=$(stat -c %Y /data/.local/state/nooted-runner/heartbeat) && [ $(($(date +%s) - t)) -lt 120 ]'
```
