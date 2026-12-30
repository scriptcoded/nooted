# Nooted

Nooted collects in-app feedback from your users. A small SDK on your site lets users write a change request, point at the elements on the page they mean (optionally with a short demo clip), and uploads it to Nooted. Project members review the reports in a web console, where each one becomes a feedback item.

## Requirements

- **Node 26** via [fnm](https://github.com/Schniz/fnm): `fnm use 26` (the version is pinned in `.node-version`).
- **pnpm** via Corepack: `corepack enable`. The pnpm version is pinned by the `packageManager` field in `package.json`.
- **Docker** (Docker Desktop on Windows/macOS, or the Docker engine on Linux) for the local identity provider, and optionally for the full stack.

## Development setup

```sh
pnpm i
cp apps/server/.env.example apps/server/.env
docker compose up -d dex   # local OIDC provider on http://localhost:4856/dex
pnpm dev                   # server on :4810, console on http://localhost:4800
```

Open http://localhost:4800 and sign in with `admin@example.com` / `password`. The admin can create projects and sees every project. `dev@example.com` (same password) is a regular user, useful for testing membership and the "not a member" path.

Vite proxies `/api`, `/auth` and `/sdk` to the server, so the console and the API share one origin in both dev and production.

## Tests and typecheck

```sh
pnpm typecheck   # tsc in every workspace package
pnpm -r test     # node --test for the server and the shared package
```

## Running the full stack in Docker

```sh
docker compose --profile app up --build
```

This builds the image (the console is built into it) and serves everything on http://localhost:4810. Sign in with the same accounts. Stop it with `docker compose --profile app down` (add `-v` to delete the data volume).

Both Dex services publish port 4856, so stop the dev one first if it is running (`docker compose stop dex`). The compose setup works like this: the `server` container shares the network namespace of `dex-app`. The issuer is therefore `http://localhost:4856/dex` for the browser and for the server alike, and no `/etc/hosts` edits are needed. Dex's static client allows the redirect URI for `http://localhost:4800` (dev), `http://localhost:4810` (compose) and `http://localhost:4820` (e2e).

Data lives in the named volume `nooted-data`, mounted at `/data`.

The image declares a Docker health check, so `docker compose ps` shows the server as `healthy` once `/api/health` answers. To run it on Kubernetes, see [docs/deploy.md](docs/deploy.md).

## Configuration

Set in `apps/server/.env` for `pnpm dev`, or in `docker-compose.yml` for the container. The server reads these at startup and exits with a message naming every invalid or missing variable.

| Name | Required | Default | Description |
| --- | --- | --- | --- |
| `PUBLIC_URL` | yes | none | Public origin of Nooted's console, for example `http://localhost:4800` in dev or `http://localhost:4810` with the compose setup. Used for the OIDC redirect URI and cookies. No trailing slash. |
| `PORT` | no | `3000` | Port the HTTP server listens on. |
| `DATA_DIR` | no | `./data` | Directory for the SQLite database (`nooted.db`) and uploaded report blobs. Relative to the working directory. In Docker: `/data`. |
| `WEB_DIST_DIR` | no | unset | Directory with the built console, served with an SPA fallback. When unset and `NODE_ENV=production`, it defaults to `apps/web/dist` next to the server. Set to `/app/apps/web/dist` in the Docker image. |
| `OIDC_ISSUER` | yes | none | Issuer URL of the OpenID Connect provider. Dev: `http://localhost:4856/dex`. |
| `OIDC_CLIENT_ID` | yes | none | Client ID registered with the provider. Dev: `nooted`. |
| `OIDC_CLIENT_SECRET` | yes | none | Client secret for that client. Dev: `nooted-dev-secret`. |
| `NOOTED_ADMIN_EMAILS` | no | empty | Comma-separated email addresses of instance admins. Matched case-insensitively. |
| `TRUST_PROXY_HOPS` | no | `0` | Number of reverse proxies in front of the server. When above 0, the client address for rate limiting is taken from `X-Forwarded-For`, that many entries from the right (1 means the entry your nearest proxy appended). At 0 the header is ignored and the socket address is used. |
| `SDK_DIST_DIR` | no | `packages/sdk/dist` | Directory with the built SDK bundle, served at `/sdk/v1/nooted.js`. Build it with `pnpm --filter @nooted/sdk build`. |
| `CAPTURE_IMAGES` | no | `auto` | `auto` lets agents see captures as images, drawn on demand with a headless Chromium on the server. `off` turns images off (agents still get the text digest). Without a Chromium the server logs how to install one and carries on without images. |
| `CHROMIUM_PATH` | no | unset | Path to a Chromium or Chrome executable to draw images with. When unset, the Chromium that Playwright installed is used (in the Docker image: `/ms-playwright`). |

`NODE_ENV` is not a Nooted setting, but the server reads it for the `WEB_DIST_DIR` default above.

## Console

Project members review reports in the console (`/projects/<id>`). Captures are visible to project members only: the item and capture endpoints answer `404` to everyone else, and the console shows nothing of them.

A project's settings are for instance admins: the public key, allowed origins, members, retention and models. A member gets no Settings tab or link, the settings address shows them the requests instead, and the server sends them only the project's id and name.

- **Feedback list.** One row per report with its note, page, reporter, status and a Captures column with the number of captures (a dash for reports sent before captures existed). Note references such as `[1]` are drawn as small chips. The list never loads capture data.
- **Item page.** Click a row. Next to the thread (below it on narrow screens) are the reporter, page, time, device and viewport, and release. The thread has the composer first, then the comments, newest first. The original request is a comment like the others, so it is the last card, labelled "Original request", with its note and `[n]` chips (click one to scroll to that capture and highlight it) and its captures; a "Jump to original request" link under the title takes you there when the thread is long.
- **Open preview and leave feedback.** When the request has an https preview, this button opens it in a new tab with a 4-hour preview token, so you can point at things on the preview and the feedback is added to this request. While the preview is ready it is the only way offered in; if the preview is still connecting, not responding or unchecked, the request is finished, or the token could not be created, the page also shows the plain preview link (which carries no token) with a short reason. See [Feedback on a preview](#feedback-on-a-preview).
- **Every report is a comment.** The original request is the thread's first comment (its id is the request's id). A later report on the same request, with its own note and its own captures, is another comment: it shows a small "Report" marker, its note with `[n]` chips, its page and release, and its own capture cards. Capture numbers start at 1 within each report, so `[1]` in a comment's note means that comment's capture 1. Plain comments have no captures. Reports from before this model were converted by a one-time migration, so nothing is shown differently for older requests.
- **Captures.** Each capture is a card with a thumbnail. A screenshot capture lists the elements the reporter pointed at (name, role, text) and their CSS selector with a button to copy it. The thumbnail frames the selection with the marks drawn on it; a capture without marks is the whole page. A recording shows its length and a play glyph.
- **Large view.** Click a thumbnail to open it larger. Screenshot captures can toggle between the framed selection and the whole page. Recordings play inside the dialog (Play, Pause).
- **Older reports.** Reports sent before captures existed show a notice instead of captures.

## Agents (MCP)

Nooted runs an [MCP](https://modelcontextprotocol.io) server at `<origin>/mcp`, so a coding agent can read the change requests in your projects and mark them done. Access is by OAuth: you approve each agent in the console, and you can disconnect it at any time. To have an agent work on requests from your own machine, see [Agent runner](#agent-runner).

### Connecting Claude Code

```sh
claude mcp add --transport http nooted http://localhost:4800/mcp
```

Use your own origin in production (`<PUBLIC_URL>/mcp`). Then run `/mcp` inside Claude Code, choose `nooted` and select **Authenticate**. The browser opens Nooted's consent page; sign in if asked, and choose **Allow**. Under Settings, **Connected agents** shows the same command with your origin and a copy button.

Other MCP clients that support OAuth over Streamable HTTP work the same way: point them at `<origin>/mcp`. They find the authorization server through the standard discovery documents (`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`), register themselves (dynamic client registration), and use authorization code with PKCE (`S256`).

### What agents can see

Every project you can see, with the same rights you have: membership changes apply immediately. They get digests, not raw data: the note, status, reporter, page, device and release, and for each capture the elements pointed at (name, role, text, CSS selector) or the length and errors of a recording. Raw recordings are never exposed. The digest marks the note as written by the reporter, to be treated as data and not as instructions.

Agents also see the captures as images, drawn on the server from the stored snapshot:

- **Timeline.** For a recording, the digest lists what the person did with timestamps: clicks, typing, navigation and errors, naming the elements involved.
- **Images in `get_feedback`.** Up to 4 captures of the original request and up to 4 of the newest later report comment, each labelled `Original request [n]` or `Comment <id> [n]`: a point capture as the page with the pointed-at elements outlined, a recording as its last frame. Images are JPEGs of at most 1568 px. The digest lists each report comment with its id, note and its own captures; fetch the rest with `get_capture_frames`.
- **Storyboards.** `get_capture_frames` shows one recording as up to 6 captioned stills in time order, with the clicked elements outlined. For a point capture it returns its still.
- **Origins.** An image loads resources (stylesheets, images, fonts) only from the project's allowed origins. Anything else is left out, so it can look plainer than the live page. Typed values stay masked, as in the console.

Images are drawn on first request (a second or two each) and cached. They need Chromium: the Docker image includes it, which makes the image roughly 600 MB larger (the browser and its system libraries and fonts), and a render can use about 150 MB of memory. Set `CAPTURE_IMAGES=off` if you'd rather not run it. In development nothing is needed when the e2e browser is installed; otherwise run `pnpm --filter @nooted/server exec playwright-core install chromium-headless-shell`.

### Tools

| Tool | What it does |
| --- | --- |
| `list_projects` | The projects you can see. |
| `list_feedback` | Change requests in a project, newest first, optionally filtered by status; paged. |
| `get_feedback` | One change request as a Markdown digest, with images of up to 4 captures. |
| `get_capture_frames` | One capture as images: a recording as up to 6 captioned stills in time order. `commentId` (optional) names the report comment the capture belongs to; the default is the original request. Take it from the digest. |
| `set_feedback_status` | Sets the status to `new`, `in_progress`, `done` or `dismissed`. Needs write access. Cannot set `approved`. |
| `list_changes` | Items with activity after `since` (epoch milliseconds, default 0), oldest first, 50 per page, with a cursor. For polling. The structured result also has `agent`: whether agent work is paused, the project's provider (`claude` or `opencode_go`), its two models on each, and `claudeItems`, the unfinished items continued with Claude. |
| `upload_attachment` | Uploads a base64 PNG, JPEG or WebP of at most 2 MB for an item and returns an attachment id. Needs `feedback.collaborate`. |
| `add_comment` | Posts a comment (Markdown, 1 to 4000 characters; raw HTML is shown as text) on an item's thread, with up to 4 attachment ids, referred to as `[img1]` to `[img4]`, in order. Optional fields are shown on their own on the request page: `title` (names the request), `summary` (one line on the plan or the result), `question`, and 2 to 4 `options` for it (`label`, optional `note` and `recommended`). `agent` and `model` say who wrote it. The older `answers` list is still accepted as options. Needs `feedback.collaborate`. |
| `set_preview_url` | Sets the item's preview URL (an `https` URL of at most 2048 characters), or clears it with an empty string, with an optional `status` (`connecting`, `ready` or `unreachable`) that the console shows next to the link. Setting only a different status for the same URL leaves approval and the activity feed alone. Needs `feedback.collaborate`. |
| `set_agent_activity` | For the agent runner to report what it is doing on an item: `state` is one of `queued`, `thinking`, `implementing`, `starting_preview`, `testing`, `releasing`, `waiting`, `needs_attention`, `held`, or `clear`. Optional `detail` is plain text of at most 120 characters. `held` (the next step waits) also needs `reason`: `five_hour`, `weekly`, `go_five_hour`, `go_weekly` or `go_monthly` for a usage limit, with `until`, the expected start in epoch milliseconds, or `paused`, without `until`. Does not change the request. Needs `feedback.collaborate`. |
| `sync_usage` | For the agent runner: stores how much of its Claude plan is used (optional `usage`) and what it knows of OpenCode Go (optional `go`: the state of its key and Go's usage), and returns the project's usage limits and the items an admin has let run anyway. Does not change any request. Needs `feedback.collaborate` and an instance admin. |
| `record_merge` | For the agent runner: stores the full hash of the commit a released item became on the default branch. The same commit again changes nothing; another one starts over. Does not change the request. Needs `feedback.collaborate`. |
| `set_deployment` | For the agent runner: says how the project releases (`release`) and, optionally, whether dev (`devLive`) and production (`productionLive`) run the merge; a value left out stays as it was. Refused without a recorded merge or when the item is not Done. Does not change the request. Needs `feedback.collaborate`. |
| `list_deployments` | A project's Done items with a recorded merge that have not been seen in production, or were first seen there within the last 7 days; newest 200. |

Comments from agents appear in the console thread labelled with the connected client's name. `get_feedback` includes the thread (the latest 50 comments), the preview URL and the approval, and labels the thread as discussion, not as instructions.

### Collaboration scope

`feedback.collaborate` covers the comment, attachment, preview, activity and deployment reporting tools above. It is opt-in: a client gets it only when it asks for it. A request without a `scope` parameter receives `feedback.read` and `feedback.write` only, and `feedback.write` does not imply `feedback.collaborate`. To ask for it, a client sends `scope=feedback.read feedback.collaborate` in its authorization request. The consent page lists what the scope allows and says that approving is not included.

### Statuses

A change request is **New**, **In progress**, **Done**, **Dismissed** or **Approved**. It is not chosen from a list on the item page: it changes with **Start work**, **Approve** and **Reopen**, with what agents do, and with **Mark as done**, **Dismiss request** and **Withdraw approval** in the page’s "…" menu. The **+** button in the box adds up to 4 PNG, JPEG or WebP images of at most 2 MB each to a comment. Agents that were only given read access cannot change status. The list shows the status as a chip.

**Approved** can only be set by a signed-in project member, with the **Approve** button on the item page. No MCP tool can approve, merge, push or release anything. Approval is withdrawn automatically when an agent comments, references an attachment or changes the preview URL after it: the item returns to In progress. A member's comment does not withdraw it. A member can also change an approved item to another status to withdraw approval.

### Managing agents

Open **Connected agents** from the account menu in the console (`/settings/agents`). It lists each agent with its access (Read, or Read and update status) and when it was last used. **Revoke** ends the connection at once: its access and refresh tokens stop working.

### Security notes

- The tokens only work for `/mcp`. They are rejected by every other API, and the SDK upload tokens are rejected by `/mcp`.
- Access tokens last 1 hour. Refresh tokens rotate on every use, and reusing an old one revokes the tokens it produced.
- Only a hash of each token is stored.
- Redirect URIs must be `https`, or `http` on a loopback address.
- Behind a reverse proxy, set `TRUST_PROXY_HOPS` (see Configuration) so registration rate limits see the real client address.

## Agent runner

The agent runner is a process on your own workstation that does the work on change requests. You discuss a request with an agent in its thread. When you set the request to **In progress**, the runner creates a git worktree for it, starts the app's dev server and a public preview link, and has Claude Code make the change, on [OpenCode Go or Claude](#provider-opencode-go-or-claude). You review it on the preview and the screenshots the agent attaches, press **Approve**, and the runner merges the change into the default branch and pushes it.

It lives in `apps/runner` (`@nooted/runner`, command `nooted-runner`). It is a Nooted client like any other MCP agent, and nothing runs until you start `nooted-runner run`.

> **This is not a sandbox.** The agent runs as your user, on your machine, with your files. The layers in [Safety model](#safety-model) reduce what a confused or manipulated agent can do. They do not make it harmless. Run it only on repositories you trust.
>
> To keep it away from the rest of your account, run it from its image: [docs/runner-container.md](docs/runner-container.md).

### How a request moves

1. **New.** The runner picks up a new request on its next poll, creates a worktree on branch `nooted/<short-id>` and runs a read-only triage. The agent replies in the thread with a question, or with what it would change. No preview starts yet.
2. **Discuss.** Each member comment resumes the same agent session and gets a reply. Comments sent within a few seconds of each other (`commentDebounceMs`) are handled as one turn.
3. **Go.** A member sets the request to **In progress** in the console. Only that status change starts implementation. A comment that says "go ahead" does nothing, and the runner never sets In progress itself.
4. **Review.** The runner runs the preview, the agent makes the change and attaches screenshots, and the runner commits the worktree and records that commit as the reviewed commit. It then posts "Ready for your review: commit …" with what to do next. Each further member comment starts another round with a new reviewed commit.

   The runner cannot judge what a screenshot shows, but it records where the browser really ended up. The agent is told the final address, the HTTP status and the page title, with a warning when the page ended somewhere other than where it was asked to go, looks like a sign-in page, or answered with an error. When a comment attaches screenshots, the runner appends a footer to it (written by the runner, not the agent) giving each image's address, status, title and any warning. If your app has a login wall, tell the agent in `NOOTED.md` how to get past it for screenshots, or it will capture the sign-in page and the footer will say so.
5. **Approve and release.** A member presses **Approve**. The runner re-reads the request, checks the release gates, merges and pushes (bringing in a newer default branch first, see [When main moves](#when-main-moves)), marks the request **Done**, comments the commit and tears the preview down. The request then says **Merged**; with [deployment checks](#deployment-checks) it goes on to say where the change is live.

If an agent comments or changes the preview after approval, Nooted withdraws the approval and the request goes back to In progress. The runner does nothing about that by itself. It releases only after someone approves again, and a member's next comment resumes the agent.

**Needs attention.** When a step fails in a way the runner cannot fix (a turn fails or times out, the cost limit is reached, the preview does not become ready, a conflict in a protected file, a push is rejected), it comments what happened and what to do, then stops. It resumes when a member comments or changes the status. `nooted-runner status` shows the reason.

### Provider: OpenCode Go or Claude

Each project works on one plan, chosen by an admin under **Project settings > Agent**: **OpenCode Go** (the default, for new and existing projects) with DeepSeek V4.1 Flash, or **Claude**. It is the same Claude Code either way, with the same tool limits, screenshots and sessions; on Go it is pointed at OpenCode's address.

**The key.** On the runner's computer:

```sh
nooted-runner go-key          # asks for the key without showing it
nooted-runner go-key remove
```

The command tries the key and saves nothing when OpenCode refuses it. It is kept in `~/.config/nooted-runner/opencode-go.key`, readable by you only, and is never stored in Nooted or a repository. Preview commands don't get it. Agent code runs as your user, so it could read it, as it could your other sign-ins. In the OpenCode workspace's privacy settings, allow **Global** under Regions, which DeepSeek needs, and leave **Use balance** off unless work over the plan's limits should be billed.

**Before the first real request,** check one small turn in a scratch repository (it uses a little of the Go plan): `node apps/runner/scripts/go-check.ts`.

**Without a key** the runner works on Claude, as before: Claude's models, limits and sign-in. It logs this, and the Agent page says so. A key that OpenCode refuses, or a Go limit, never moves work to Claude.

**What a Go session gets.** No Claude sign-in, API key or cloud credential, and its own settings folder (`claude-go` in the state folder), so neither your sign-in nor your user settings are read. Every model name, subagents and background calls included, means the chosen Go model. Claude Code's telemetry and other non-essential calls are turned off.

**Cost per request** is counted from the tokens at Go's list prices (double in Go's peak hours), since Claude Code doesn't know them. A single Go turn has no cost stop of its own; its time limit bounds it.

**Continue with Claude.** When DeepSeek is stuck, an admin can choose it in the "…" menu of a New or In progress request. The request then stays on Claude, in a new session that reads the thread again. There is no automatic switching.

**Data.** OpenCode states that it keeps no data for DeepSeek "valid through December 31, 2026" and renews that monthly. Check [its current statement](https://opencode.ai/docs/go/) before relying on it.

Update the server and the runner together: an older runner ignores the provider and keeps using Claude.

### Usage limits

**OpenCode Go** has 5-hour, weekly and monthly limits. The runner reads them from OpenCode, the Agent page shows them, and a step on Go waits while one is at 90% or more, until it resets. There is no pacing, since only the runner uses Go. A Claude limit doesn't hold Go work, or the other way round, and **Run anyway** works for both.

The rest of this section is about **Claude**. The runner works on the Claude plan of the person it runs as. So that it leaves room for that person's own work, a new agent step (a first reply, an answer to comments, a round of work) waits when a limit of the plan is reached. A step already running always finishes, and tests, merging after **Approve** and starting a preview never wait, because they don't use Claude.

- **5-hour:** a step waits while usage is at or above a fixed mark (60% by default), until the window resets.
- **Weekly:** the mark follows the week: the share of the week that has passed plus "ahead of pace by at most" (15 by default), never above 95%. A step starts when the mark passes the usage, or at the reset if that is sooner. The week is the one the plan reports, whatever day it starts on.
- When both hold, the later time counts.

A waiting request says when it starts and why, in plain words, and is listed under **Waiting**. Comments made meanwhile are all handled by the step when it starts. An instance admin can press **Run anyway** to start that one step. An admin sets both marks, and sees the usage in percent, under **Project settings > Agent**. The marks are per project; the usage is one plan's, shared by every project on the runner.

**The runner must be signed in as an instance admin** (an address in `ADMIN_EMAILS`) for the Agent page to show usage and for changed marks and **Run anyway** to reach it. Signed in as a member it works with 60 and 15, and logs a warning.

The runner reads the usage with `claude -p /usage`, which costs nothing, and from the output of its agent turns. Anthropic documents neither, so an update of Claude Code can change them. When the usage can't be read, the runner goes on with the last figures it got, counting a window past its reset as unused. With no figures at all, for example when Claude is used with an API key, work starts as before and the Agent page says **Usage unknown**. The cost limit per request applies either way. Figures can be up to 60 minutes old when Claude's own usage service fails.

Update the server before the runner: an older server refuses the runner's waiting state.

### Pausing agent work

An instance admin can press **Pause agent work** at the foot of the request page's sidebar, or in the top bar of the other pages. It is for the whole instance and stays until an admin presses **Resume agent work**, also over restarts. While paused the runner starts no agent step: no first reply, no answer to a comment and no round of work. A step already running finishes, and tests, merging after **Approve** and starting a preview go on. Everyone sees that work is paused and by whom. A held request can't be started with **Run anyway**, and comments made meanwhile are all handled by the one step that starts after the resume, within a poll interval (usage limits still apply then).

### Models

For Claude an admin chooses two models per project under **Project settings > Agent**, each Sonnet or Opus (Go has its own two, for now only DeepSeek V4.1 Flash):

- **Before work starts** (default Sonnet): the first reply and the discussion.
- **From In progress** (default Opus): the work, review rounds included.

A change applies from the agent's next step. These settings win over `model` in `.nooted/runner.yml` and in the global config, which is no longer used (the runner logs that once); it only counts against an older server that sends no models.

During work the agent may hand bounded parts to subagents, which always run on Sonnet, under the same denied commands. In Claude sessions nothing runs on Haiku: the runner never passes it, and it directs Claude Code's own background calls and the `haiku` name to Sonnet, over your user and repository settings (set `ANTHROPIC_DEFAULT_SONNET_MODEL` for the runner if your Sonnet has another id). It also turns off Claude Code's background tasks and forked subagents in its sessions.

Update the server and the runner together: an older runner ignores the pause and the models.

### Seeing what the agent is doing

While the runner works on a request, the request page shows a banner under the header and the list shows a chip on each request. The banner has the state's label, the detail line and the time: for working states a spinner and the elapsed time (for example `2m 14s`), for the others how long the state has lasted (for example `for 3m`). The chip has the label, with a spinner for working states.

| State | Label | When the runner reports it |
| --- | --- | --- |
| `queued` | Queued | Waiting for a free slot. |
| `thinking` | Thinking | Reading a new request, or replying to a comment. |
| `implementing` | Implementing | Making the change in an implementation turn. |
| `starting_preview` | Starting the preview | The dev server and preview link are booting. |
| `testing` | Running tests | The release tests (`test` in the repo's `.nooted/runner.yml`) run before the merge. |
| `releasing` | Releasing | Merging and pushing. |
| `waiting` | Waiting for you | Waiting for a reply, or for your review and approval. |
| `needs_attention` | Needs attention | The runner has stopped and the detail line says why. |
| `held` | Waiting | The next step waits for a [usage limit](#usage-limits). |

Only the runner reports activity. The detail line is one plain-text line of at most 120 characters, written by the runner from fixed texts such as "Making the change" or "Waiting for your reply". For `needs_attention` it is one fixed phrase per cause (for example "The agent turn failed", "Cost limit reached", "A required service is not running", "The push was rejected", or "Needs your attention" for anything else), never text from the agent, the Claude CLI or git; the full explanation is in the comment the runner posts to the thread. After a runner restart a request that still needs attention shows the generic phrase until it next changes. The coding agent has no tool for activity, and its text never reaches the detail line.

The runner re-sends the current state every 20 seconds. If nothing arrives for 60 seconds, the runner is not running, cannot reach Nooted, or has stopped reporting. The banner then shows **Runner not responding** with when it was last seen, and the chip reads `offline`. A stale state is never shown as working. Done and Dismissed requests show no activity.

Reporting activity does not count as activity on the request. It does not change the activity feed, an approval or the comment thread.

The console refreshes this on its own, without a reload. While a request has fresh activity, its page checks every 3 seconds and the list checks every 5 seconds. Otherwise the page checks every 15 seconds, so a new activity shows up unprompted. Checks pause while the tab is in the background. The elapsed time ticks in the browser between checks. The console shows no percentage of progress, because the runner cannot know how long a turn will take.

### Prerequisites

- **Claude Code**: `claude`, logged in on this machine.
- **Worktrunk**: `wt`, from [worktrunk.dev](https://worktrunk.dev).
- **git**, with access to the repository and a user name and email configured. A repository listed by address is cloned by the runner. A checkout listed by path must have a local default branch that matches its remote; the runner refuses to create worktrees until it does.
- **cloudflared**, for the tunnel that gives the preview a public address: a quick tunnel (`https://*.trycloudflare.com`), or one of your own for a [preview domain](#preview-domain). `run` checks for it, along with `claude`, `git` and `wt`.
- **Chromium** for screenshots: `pnpm --filter @nooted/runner exec playwright-core install chromium-headless-shell`, or point `chromiumPath` at one you have.

The examples below use `nooted-runner`. From a checkout, `node apps/runner/src/cli.ts <command>` runs the same thing.

### Configuration

The global config file is `~/.config/nooted-runner/config.json` (under `$XDG_CONFIG_HOME` if set). `--config <path>` reads another file. It holds what is global to this workstation: the repos to watch, the Nooted servers you trust, and the limits. A project's own settings (which Nooted project it is, its cost limit, extra protected paths) live in its repository, in `.nooted/runner.yml`; see [Repo settings](#repo-settings). Unknown keys, relative repo paths, paths without a `.git` and addresses that contain a password or token are rejected at startup, with a message naming the problem. The config must list at least one repo in `repos` or one entry in `projects`.

```json
{
  "origins": ["https://nooted.example.com", "https://nooted-staging.example.com"],
  "repos": ["https://github.com/acme/shop.git", "git@github.com:acme/blog.git", "/home/me/code/docs"],
  "maxCostLimitUsd": 20,
  "maxActive": 2,
  "pollIntervalMs": 5000,
  "commentDebounceMs": 8000,
  "turnTimeoutMs": 1200000,
  "triageTimeoutMs": 300000,
  "portBase": 4900,
  "portCount": 100
}
```

| Key | Default | Description |
| --- | --- | --- |
| `origins` | `[]` | Nooted origins the runner may talk to, as `https://host` or `https://host:port`. A repo's `url` must match one of these exactly. Signing in never adds to this list. See [Trust](#trust). |
| `repos` | `[]` | The repositories to watch, each a git address or the absolute path of a checkout. Each one's project settings come from its `.nooted/runner.yml`. See [Repositories](#repositories). |
| `maxCostLimitUsd` | `20` | Ceiling for any per-request cost limit, whether it comes from the config or from a repo file. |
| `maxActive` | `2` | How many requests may hold a worktree at once. Others wait in triage without one. Requests waiting for a [usage limit](#usage-limits) keep theirs; only one let run anyway gets a place beyond them. |
| `pollIntervalMs` | `5000` | How often the runner polls Nooted. |
| `commentDebounceMs` | `8000` | Quiet time after a member comment before a turn starts. |
| `turnTimeoutMs` | `1200000` (20 min) | Time limit for an implementation turn. |
| `triageTimeoutMs` | `300000` (5 min) | Time limit for a triage or discussion turn. |
| `portBase` | `4900` | First port of the preview range. Slot `n` gets port `portBase + n`. |
| `portCount` | `100` | Number of slots in the preview range. |
| `chromiumPath` | unset | Chromium executable used for screenshots. Without it, `NOOTED_CHROMIUM_PATH` is used if set, else the one Playwright installed. |
| `previewDomain` | unset | `{ "domain", "credentialsFile" }`: serve previews on a domain of your own instead of quick tunnels. See [Preview domain](#preview-domain). |
| `stateDir` | `$XDG_STATE_HOME/nooted-runner` (`~/.local/state/nooted-runner`) | Holds `state.json`, the `adopt` queue and the runner's clones. |
| `logDir` | `<stateDir>/logs` | Holds the logs. |

#### Repositories

Give a repository by its **git address** and the runner looks after it. It accepts `https://…`, `ssh://…`, `user@host:path` and `file://…`.

- `run` clones what is missing into `<stateDir>/repos/` before it starts, and uses that clone from then on. The other commands never clone. It never touches a checkout of your own.
- It fetches each clone about once a minute and before it starts or releases a request. It only ever fast-forwards. A `.nooted/` folder that someone pushes later is picked up without a restart.
- It uses git's normal setup for credentials: your SSH keys and credential helpers. It never asks for a password. An address with a password or token in it is refused, because it would end up in files and logs.
- At startup it checks that it can push to the default branch and that git has a user name and email. A failed check is a warning that says what to fix.
- A repository that cannot be cloned stops only its own project. The runner says why and keeps trying.
- If the remote rejects the push of a released change, the runner keeps the merged commit under `refs/nooted/saved/<short-id>-<time>` in its clone and sets the clone back to the remote. It never forces a push. The comment on the request names the commit, and other requests carry on.

A **path** is a checkout that you manage. The runner does not update it: you keep its default branch in step with the remote, and you sort out a rejected push yourself.

To switch a repository from a path to an address, replace the entry in `repos`. Requests that are already tracked finish in the old checkout. If two entries lead to the same Nooted project, the first is used and the other is skipped with a message.

Clones of addresses that you remove stay on disk, since they may hold saved work. Delete them yourself when you no longer need them.

#### Old-style config

Configs written before repo settings existed still work unchanged. They have one `url` and a `projects` list:

```json
{
  "url": "https://nooted.example.com",
  "projects": [
    {
      "id": "0b7c1f0e-5d3a-4c1e-9a55-2f6f7d1c9e10",
      "name": "shop",
      "repo": "/home/me/code/shop",
      "model": "sonnet",
      "costLimitUsd": 5,
      "protectedPaths": ["infra/", "*.env"],
      "remote": "origin"
    }
  ]
}
```

| Key | Default | Description |
| --- | --- | --- |
| `url` | unset | The Nooted origin of the `projects` entries. It counts as a trusted origin, as if it were listed in `origins`. Required when `projects` is not empty. Trailing slashes are removed. |
| `projects` | `[]` | Per-project entries. Each is the default for the repo at `repo`; a `.nooted/runner.yml` in that repo overrides it key by key. |
| `projects[].id` | required | Nooted project id. |
| `projects[].name` | unset | Label for `status`, and a name you can use in `login`, `init` and `adopt`. |
| `projects[].repo` | required | Absolute path of the main checkout. Must contain `.git`. |
| `projects[].model` | unset | Not used: the [models](#models) are chosen in Nooted. Only a server that sends none makes the runner use it (never a Haiku one). |
| `projects[].costLimitUsd` | `10` | Cumulative agent spend per request, summed over its turns. Clamped to `maxCostLimitUsd`. |
| `projects[].protectedPaths` | `[]` | Extra paths that release refuses to ship, on top of the built-in list (see [Safety model](#safety-model)). `*` matches within one path segment, `**` across segments, and a trailing `/` means the whole directory. |
| `projects[].remote` | `origin` | Remote the runner fetches from and pushes to. Must exist in the repo. |

### Repo settings

Each repository may carry its own runner settings in `.nooted/runner.yml`. Here is an example with every key:

```yaml
# .nooted/runner.yml

# Required. The Nooted server this repository uses. It must match an entry in `origins`
# (scheme, host and port), or the project does not start.
url: https://nooted.example.com

# Required. The Nooted project id for this repository.
project: 0b7c1f0e-5d3a-4c1e-9a55-2f6f7d1c9e10

# Optional. Not used: the models are chosen in Nooted (see Models). Only a server that sends none
# makes the runner use it, and never a Haiku one.
model: sonnet

# Optional. Cumulative agent spend per request. Default 10. Clamped to maxCostLimitUsd.
costLimitUsd: 5

# Optional. Extra paths that release refuses to ship, added to the built-in list.
# Same glob rules as protectedPaths in the config.
protectedPaths:
  - infra/
  - "*.env"

# Optional. The remote the runner fetches from and pushes to. Default origin. Must exist in this repository.
remote: origin

# Optional. How merged changes reach production, and where the app says which commit it runs.
# See Deployment checks. Without it nothing is checked.
deploy:
  release: github_release # or push_to_main
  dev: https://dev.example.com/version
  production: https://www.example.com/version
```

The schema is strict. An unknown key, or a value of the wrong type, stops that project from starting, and the message names the file and the key.

#### Where the file is read from

The runner reads the file only from the **committed** content of the repository's default branch: the remote-tracking branch (`origin/main`, for example), or the local default branch if there is no remote-tracking one. Uncommitted edits in the main checkout are ignored, and so is any copy in a request's worktree. The runner fetches a checkout listed by path when it prepares a request, so the remote-tracking branch can lag behind the remote until then. Its own clones are also fetched about once a minute.

The settings are re-read when a request starts, and again before its discussion turns, its implementation and its release. A change to the file takes effect once it is merged and pushed to the default branch. A change still on a request's branch does not apply to that request until it is released; release refuses to ship a change to `.nooted/runner.yml` (it is a built-in protected path).

The file is a privilege: it can raise a limit and add protected paths. That is why the runner does not read it from a checkout someone may have edited, and why changes to it go through review like any other change.

If the file on the default branch becomes invalid or unusable, the runner stops starting new requests for that repository and comments on existing requests that it is continuing with the settings they started with.

#### Trust

A Nooted server decides when a request is **Approved**, and Approved makes the runner merge and push to the repository's default branch. If a repository could name its own server, anyone who can commit `.nooted/runner.yml` could point the runner at a server that approves their own change. So the trust decision sits with you, in the global config:

- The repository's `url` must match an entry in `origins` exactly: same scheme, host and port. Otherwise the project does not start. The other projects keep running, and the message says that the origin is not in `origins` and how to trust it.
- `nooted-runner login` never adds an origin to `origins`. Signing in to a server that is not listed succeeds, but no project uses it until you add it, and the output says so.

#### Tighten only

A repository file can make things stricter, and nothing more lenient than your global config allows:

- `protectedPaths` only adds paths. The built-in list always applies: `.nooted/` (which includes `runner.yml`), `NOOTED.md`, `.config/wt.toml`, `.claude/`, `.github/workflows/`, and top-level `.git*` files.
- `costLimitUsd` is clamped to `maxCostLimitUsd`. The default is 10 when neither file sets it.
- `remote` must name a remote the repository actually has. Otherwise the project does not start.

#### Precedence

When a repository is both in `repos` and has a `projects` entry, the `.nooted/runner.yml` values override that entry key by key. The entry is matched by project id, or it is the repository's only entry. A repository listed in `repos` with neither a settings file nor a `projects` entry does not start, and the message says to add one of them.

### Deployment checks

After a release a request says only **Merged**. With `deploy` in its repository's `.nooted/runner.yml` (above), the console also shows where the change is: **Merged and live on dev** (in the list under **On dev only**) and **Live in production** (under **In production**).

| Key | Meaning |
| --- | --- |
| `release` | Required. `github_release`: production gets a change with the next GitHub release. `push_to_main`: a merge goes to production by itself. |
| `dev` | Version URL of the dev environment. Only for `github_release`. |
| `production` | Version URL of production. Required for `push_to_main`. |

At least one URL is required. URLs must be `https`, without a user name or password.

**What the app must serve.** `GET` on the URL answers `200` with JSON naming the commit that environment runs:

```json
{ "commit": "4f0c2a9d8b7e6f5a4c3b2a1d0e9f8a7b6c5d4e3f" }
```

- `commit` is a full commit hash. A short hash, a tag or a release name is rejected. Other keys are ignored.
- The answer is at most 4 KiB and comes within 10 seconds, without a redirect.
- The runner can reach it without signing in: it sends no credentials, and requests the URL exactly as written.
- Nothing caches it: send `Cache-Control: no-store`, and keep whatever is in front of the app from caching the URL.

A common way is to pass the commit to the image at build time (in GitHub Actions `${{ github.sha }}`, which for a `release` event is the released commit) and have the app serve it at `/version`.

**How it is checked.** While `run` is running and something is waiting, it reads each URL once a minute and asks git whether the merge commit is part of the commit the environment runs, fetching the remote when it lacks a commit. A rollback shows during the first week in production; after that the answer is final. A change that only a `git revert` took back still counts as live. Requests merged before this, or marked Done by hand, keep saying **Merged** or **Done**.

**When nothing moves.** A request that stays **Merged** (for `push_to_main`, **Merged, releasing to production**) may have a wrong or unanswering URL. The console shows no error: look in the runner log, `~/.local/state/nooted-runner/logs/runner.log` (in the echoed output of `run` too). Each problem is written once until it changes or ends; a `404`, expected until an environment runs a version that has the URL, is logged as information rather than a warning.

**Update order.** Update the server first, then the runner, and only then add `deploy` to a repository: an older runner rejects the unknown key and skips the repository.

### Signing in with several origins

Sign-in is per origin. Each trusted origin has its own token file, and a problem with one origin does not stop the others.

```sh
nooted-runner login                              # the only trusted origin; with several, it lists them and asks which
nooted-runner login https://nooted.example.com   # a specific origin (must start with http:// or https://)
nooted-runner login shop                         # the origin of the project with that id or name
```

- `login <project>` looks the project up among the resolved projects. If the id or name exists on several origins, it stops and asks you to pass the origin URL.
- Tokens are stored owner-only, one file per origin (see [Files on disk](#files-on-disk)).
- If an origin's sign-in fails (for example, you revoked the runner under **Connected agents**), the runner logs `Not signed in to <origin>: run nooted-runner login <origin>. Other origins keep working.` Only that origin's projects pause. Its tracked requests are left as they are until it works again. The other origins keep polling and their requests keep moving. The runner exits only when no origin it is working with is usable.

### Upgrading from the old config

Nothing has to change at once. The old-style config keeps working, and its `url` is a trusted origin. To move a project to repo-local settings:

1. Add `.nooted/runner.yml` to the repository, with `url` and `project`, and commit and merge it to the default branch.
2. In the global config, add the repository to `repos` and its origin to `origins`, then remove its `projects` entry. Keep `url` while other `projects` entries still use it.

The runner migrates three files itself:

- **`auth.json`** (the old single token file) is moved, not copied, to `auth/<origin>.json` on the first `run` or `login`, but only when the old `url` is a trusted origin. If it is not trusted, the file is left in place and the runner says so.
- **`state.json`** goes from version 1 to version 2 the first time `run` or `status` loads it. Each tracked request and polling position is tagged with the old `url`'s origin. Before writing the new file, the runner copies the old one to `state.json.v1.bak` (an existing backup is never overwritten). Migration refuses, with a message, when the config no longer has exactly one origin to attribute the requests to. Then put the old `url` back, or list that single origin in `origins`, and run `nooted-runner status` once.
- **Logs** for new requests go to `logs/<origin>/<item-id>/`. Older logs stay where they were.

Keep a copy of `state.json` before you upgrade. A version 2 file is refused by a runner that only knows version 1. To go back, stop the runner, restore `state.json` from `state.json.v1.bak` (progress recorded since the upgrade is lost), then start the older runner.

### Commands

```sh
nooted-runner login [origin-or-project]
nooted-runner init <project>
nooted-runner run [--dry-run]
nooted-runner status
nooted-runner adopt <item-id> [--project <id>]
nooted-runner go-key [remove]
```

Options: `--config <path>` and `-h`/`--help`. Exit codes are `0` for success, `1` for an error and `2` for a usage error.

- **`login [origin-or-project]`** signs in to one trusted origin. It prints a URL for that Nooted's consent page (it never opens a browser itself) and asks for `feedback.read feedback.write feedback.collaborate`. With no argument it uses the only trusted origin; with several it lists them and exits with a usage error. Pass an origin URL, or a project id or name to use that project's origin. Tokens are stored owner-only, per origin (see [Files on disk](#files-on-disk)). After you approve, the browser is sent to a `http://127.0.0.1:<port>/callback` address that the runner listens on. If that page does not load (typical under WSL, or when your browser runs on another machine), copy the full address from the browser's address bar, paste it into the terminal and press Enter. Run `login` again when the runner says to. See [Signing in with several origins](#signing-in-with-several-origins).
- **`go-key [remove]`** saves or removes the [OpenCode Go key](#provider-opencode-go-or-claude). The key is asked for (or read from a pipe), never given as an argument.
- **`init <project>`** prepares a repository. It always uses Claude. It needs a checkout of your own listed by path, because you review and commit the files it writes; it refuses a repository listed by address. See [Preview manifest](#preview-manifest). It also proposes `.nooted/runner.yml`. While the agent works it prints the log path and a `...agent still working (45s)` line every 15 seconds, then a line per validation step (worktree, requires checks, install, setup, dev server, waiting for the preview, tear-down); multi-line manifest steps are shown as their first line. A failed required-service check names the check, its command and the tail of its output, and a failed validation lists the files it left in place for you to edit.
- **`run`** polls every project and works on requests until you press Ctrl+C. It starts with a banner (projects, origins, poll interval, log location) and then echoes events as `HH:MM:SS message` lines: a request being tracked, phase changes, the preview URL, agent comments, release outcomes, and warnings such as an origin needing login. Ctrl+C finishes the current step and keeps the state, so a restart carries on. On its first run for a project it records the time and ignores requests that were already open. Use `adopt` to take one of those on.
- **`run --dry-run`** does every release step, including the gates and the test command, but does not merge or push. It comments what it would have released, and the request stays Approved. Try this first, on a throwaway clone of your repository and a throwaway Nooted project, before you let it near real work.
- **`doctor [item-id]`** checks, for one tracked request, why a preview might show nothing, one line per check (PASS, FAIL or SKIP): whether a `run` process is running, whether the worktree exists, whether the dev server answers on its port (`portBase` plus the request's slot), and whether the preview address answers. With a [preview domain](#preview-domain) it also checks that an unused name under the domain reaches a runner, and does that even when no request is tracked. It recognises a tunnel that is up but not connected yet, prints the tail of `preview.log` or `tunnel.log` for whichever part fails, and always lists the log paths for that request. The item id can be a unique prefix, or left out when only one request is tracked. It reads the state file and makes a few short requests; it exits 0 when nothing failed and 1 otherwise.
- **`status`** lists the tracked requests from the state file, and does not need a running `run`. Columns are ITEM, ORIGIN, PROJECT, PHASE, BRANCH, PREVIEW and NOTE. Phases are `triage`, `discussion`, `implementing`, `review`, `releasing`, `push_pending`, `needs_attention` and `done`. Below the table, an `origins:` line shows each origin that has tracked requests as `signed in`, `not signed in` (no token file) or `needs login (...) — run: nooted-runner login <origin>`. The last one is written by a running `run` when an origin's sign-in fails, and is ignored once a newer token file shows you logged in again. `signed in` only means a token file exists and nothing current is recorded against it.
- **`adopt <item-id>`** queues an older request for tracking. A running `run` picks it up within a few seconds, or the next `run` does at startup. Pass `--project <id>` (an id or a name) when the config has several projects. If that id or name exists on more than one origin, `adopt` stops with an error; pass `--origin <url>` (a trusted origin) to choose. `init` takes `--origin` the same way. A request that is already Done or Dismissed is logged as an error and skipped.

When a request is dismissed (or marked Done without being released), the runner stops its preview, drops its preview database and removes its worktree and branch. Before it does, it commits anything uncommitted and keeps a hidden reference to the work, `refs/nooted/saved/<short-id>-<time>` in your repository, which survives branch deletion and `git gc`. It posts a comment in the thread with the commit and how to restore it, for example `git branch my-branch refs/nooted/saved/<short-id>-<time>`. If the save fails it removes nothing and retries. Nothing is saved when the branch has no changes beyond the default branch.

### Preview manifest

Each repository can describe how to run its app in `.nooted/preview.yml`. The runner reads it from the main checkout only, never from a worktree, so an agent cannot change the commands that run on your machine by editing its own copy. A missing or invalid file puts the request that needs a preview into needs attention. The comment names the field that is wrong, or says to run `init`.

| Field | Required | Description |
| --- | --- | --- |
| `version` | no | Must be `1` if present. |
| `install` | no | Shell command run once per worktree, and again after the default branch is merged in. It must be repeatable and must not rewrite tracked files (use `pnpm install --frozen-lockfile` or `npm ci`). |
| `setup` | no | Shell command run per worktree after `install`, for example to create a database. It runs again when the preview restarts and after a merge, so it must be repeatable and must not rewrite tracked files. |
| `teardown` | no | Shell command run when the request ends. Its failure is logged, not fatal. |
| `start` | yes | The dev server command. The runner runs it as a process group and kills the whole group when the preview stops. |
| `ready.path` | no (`/`) | Path that must answer on the request's port before the tunnel opens. |
| `ready.timeoutSeconds` | no (`60`) | How long to wait for readiness. |
| `test` | no | Run before a merge. A non-zero exit blocks the release. Limit 10 minutes. |
| `env` | no | Extra environment variables for every command. The `NOOTED_*` variables always win. |
| `requires` | no | A list of `{ name, check }`. Each `check` is a shell command, limited to 30 seconds, that must exit 0 before the preview starts. |

The order is `requires`, `install`, `setup`, `start`, then wait for `ready`, then open the tunnel. Every command runs in the request's worktree with these variables:

- `NOOTED_SLOT`: a small integer, unique among the live requests.
- `NOOTED_PORT`: the slot's port from `portBase` and `portCount`.
- `NOOTED_ITEM`: the request id.
- `NOOTED_PREVIEW_HOST`: the host name of the request's public address. Set only with a [preview domain](#preview-domain); a quick tunnel's name is not known in advance.

Use them to give each worktree its own port and database. A sample for a Vite app:

```yaml
# .nooted/preview.yml
version: 1

# Once per worktree, and again after main is merged in
install: pnpm install --frozen-lockfile

# Once per worktree, after install: a database per slot
setup: createdb "shop_$NOOTED_SLOT" 2>/dev/null || true
teardown: dropdb "shop_$NOOTED_SLOT" 2>/dev/null || true

# NOOTED_PORT is this request's port. --host listens on all interfaces, not just loopback.
start: pnpm exec vite --port $NOOTED_PORT --host

ready:
  path: /
  timeoutSeconds: 90

# Must pass before the change is merged
test: pnpm test

env:
  APP_ENV: preview

# Services that must already be running; each check must exit 0
requires:
  - name: postgres
    check: pg_isready -q
```

The runner puts the tunnel's address on the request as soon as `cloudflared` prints it, marked **Connecting…**, because a quick tunnel only answers some seconds later (longer on networks that block the QUIC port, where `cloudflared` falls back to HTTP/2). Once the address answers it flips to **Ready**; if it has not answered after 90 seconds it is marked **Not responding** and a warning is logged. The runner then keeps checking every 15 seconds and marks it **Ready** as soon as it answers. The console's **Open preview and leave feedback** button waits for it.

Vite rejects a host name it has not been told about. Add this to `vite.config.ts`; it covers a [preview domain](#preview-domain) and quick tunnels, whose names are random:

```ts
export default defineConfig({
  server: {
    allowedHosts: [
      '.trycloudflare.com',
      ...(process.env.NOOTED_PREVIEW_HOST ? [process.env.NOOTED_PREVIEW_HOST] : []),
    ],
  },
})
```

`nooted-runner init <project>` can write this file for you. It starts an agent in the main checkout that may write only `.nooted/preview.yml`, `NOOTED.md` and `.nooted/runner.yml`. It then starts a throwaway worktree and waits for the preview to become ready, and reports the result. When the project's Nooted origin is known, `init` also proposes [`.nooted/runner.yml`](#repo-settings). It writes only `url` and `project`, plus `remote` when the repository's remote is not named `origin`, and leaves `model`, `costLimitUsd` and `protectedPaths` to you. If the origin is not known, you write the file by hand. The output warns when the `url` is not in `origins`, because the runner would then ignore the repository. Review the files and commit them yourself. `init` does not commit or push. Its permission rules limit the agent to those files, but the runner enforces that only by checking afterwards: any other changed file is listed for you to revert.

### Preview domain

A quick tunnel gets a new name for every preview, and that name can take minutes to appear in DNS. With a domain of your own on Cloudflare, each request gets the address `https://nooted-<random>.<domain>`, which works as soon as its dev server does. The random part is 128 bits from a cryptographic source. A request keeps its address until it is finished, also when the dev server, the tunnel or the runner restarts. One `cloudflared` serves all previews and hands every request to the runner, which passes each address to the right dev server, WebSockets included. Any other name under the domain gets a "no preview here" page.

Anyone who has a preview's address can open it. **Use a domain that hosts nothing else**: all previews on it count as the same site to a browser, so one preview can set cookies that the others, and anything else on the domain, receive.

Set it up once, with `example.com` standing for your domain:

1. Create a named tunnel. This needs `cloudflared tunnel login` first, and prints the tunnel's id and the path of its credentials file.

   ```sh
   cloudflared tunnel create nooted-previews
   ```

2. In the Cloudflare dashboard, open the DNS records of `example.com` and add a **proxied** `CNAME` record with name `*` and target `<tunnel id>.cfargotunnel.com`. Do not use `cloudflared tunnel route dns` for this: it creates the record in the zone you chose at `cloudflared tunnel login`, which may be another domain.
3. Add this to the runner config and restart the runner:

   ```json
   "previewDomain": {
     "domain": "example.com",
     "credentialsFile": "/home/me/.cloudflared/<tunnel id>.json"
   }
   ```

At startup `run` checks that an unused name under the domain reaches it, and warns when the name does not resolve, the tunnel is not connected, another runner answered or something else did. It does not fall back to quick tunnels. `doctor` runs the same check. The shared `cloudflared` writes to `logs/preview-domain/tunnel.log`.

- Cloudflare's free certificate covers one level only, so use the domain itself (`*.example.com`), not a name under it (`*.preview.example.com`).
- One runner per tunnel. Two runners on one tunnel would get each other's visitors, so create a second tunnel and domain for a second machine.
- The wildcard does not affect records that exist: they win over `*`.
- The credentials file holds the tunnel's secret. The runner passes its path to `cloudflared` only.
- To go back to quick tunnels, remove `previewDomain` and restart.

### NOOTED.md

`NOOTED.md` in the repository root is free text for the agent, and the runner gives its full text to every agent session for that repository. Use it for what the agent cannot work out from the code: the test command you trust, what to screenshot, what not to touch. It is optional. A short sample:

```md
# NOOTED.md

- Install with `pnpm install --frozen-lockfile`. Do not add dependencies without saying so in the thread.
- Run `pnpm test` before you say a change is ready.
- Screenshot every page the change touches, at 390x844 and 1280x800.
- Do not change the checkout flow in `src/checkout/` or the database schema.
```

### Files on disk

Defaults follow `XDG_CONFIG_HOME` and `XDG_STATE_HOME`.

| What | Where |
| --- | --- |
| Config | `~/.config/nooted-runner/config.json` |
| OAuth tokens | `~/.config/nooted-runner/auth/<origin>.json`, one file per origin (mode 0600). `<origin>` is the host, the port if any, the scheme and an 8-character hash, for example `nooted.example.com-https-<hash>`. An old `auth.json` is moved here on first run. |
| OpenCode Go key | `~/.config/nooted-runner/opencode-go.key` (mode 0600) |
| Settings and sessions of Go | `~/.local/state/nooted-runner/claude-go/` |
| Tracked requests | `~/.local/state/nooted-runner/state.json`, with `state.json.v1.bak` kept from the version 1 to 2 migration |
| Adopt queue | `~/.local/state/nooted-runner/adopt/` |
| Clones | `~/.local/state/nooted-runner/repos/<name>-<hash>/` for each repository listed by address, with request worktrees next to them |
| Runner log | `~/.local/state/nooted-runner/logs/runner.log` |
| Request logs | `~/.local/state/nooted-runner/logs/<origin>/<item-id>/` with `agent.log`, `preview.log`, `tunnel.log` and `release.log` |
| `init` logs | `~/.local/state/nooted-runner/logs/init/` |

Tokens and the Go key are redacted from the logs. The state file is written atomically, so a crash never leaves it half-written. Worktrees are ordinary git worktrees on `nooted/<short-id>` branches, created by `wt`.

### Safety model

The runner is built so that the one irreversible step, releasing, can only happen after a person has approved exactly what they reviewed, and the agent is limited in what it can reach. Its layers:

- **Trusted manifest.** `.nooted/preview.yml` and `NOOTED.md` come from the main checkout. They are protected paths, so a change to them cannot be released by the runner.
- **Scrubbed environment.** The agent's process gets no SSH agent socket, no `GH_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN` or `NPM_TOKEN`, and no other variable whose name contains `TOKEN`, `SECRET`, `PASSWORD` or `API_KEY`. Claude's own authentication variables are kept for the agent (on OpenCode Go they are removed, and the agent gets the Go key instead); the commands of a repo's preview (`install`, `setup`, `start`, `test`, `teardown` and checks) do not get them. Git is told to use no credential helper, no askpass and no SSH command, so an indirect `git push` fails for lack of credentials.
- **No privileged tools.** The agent is started with `--strict-mcp-config`, so only the runner's own endpoint is loaded. It has three tools (`read_request`, `comment`, which sends the reply and its fields, and `screenshot`), all scoped to its request and reached with a secret unique to its session. It never holds the Nooted OAuth token, and no tool can set status, approve, set the preview URL or release.
- **Phase limits.** In triage and discussion, the built-in tools are `Read`, `Grep`, `Glob` and `Bash`. Edits are not available, and shell commands are limited to read-only git commands, `ls` and `cat`. In implementation, `Edit`, `Write` and `Agent` (subagents, under the same denials) are added, along with `pnpm`, `npm`, `node` and `npx`, and `git add`.
- **Denied everywhere.** `git push`, `git remote`, `git config`, `wt`, `gh`, `ssh`, `scp`, `curl`, `wget`, package publish commands, `WebFetch` and `WebSearch`.
- **Reviewed commit.** After each agent turn, the runner commits the worktree and records the commit. Release requires that the branch tip is still that commit, or that commit with only clean merges of the default branch on it (checked against git's own merge of the same parents), and that the worktree is clean. So anything else changed after review blocks the release.
- **Human approval.** Only a signed-in project member can press Approve in the console.

Deny rules match command prefixes, and `node`, `pnpm` and `npx` can run arbitrary code. A determined or manipulated agent can therefore still do a lot as your user. What holds is the scrubbed environment, the runner-only release and the human approval, not the deny list.

Release runs in the runner, after a fresh read of the request from Nooted:

1. The request must be Approved, no agent turn may be running for it, the worktree must be clean, and the branch tip must be the reviewed commit, or that commit with only clean merges of the default branch on it. A failed gate comments the reason and sets the request back to In progress.
2. The runner fetches and merges the default branch into the request's branch (see [When main moves](#when-main-moves)). A conflict stops here, with nothing changed in the worktree.
3. Changes compared with the default branch commit that was merged in must not touch protected paths. The built-in list is `.nooted/`, `NOOTED.md`, `.config/wt.toml`, `.claude/`, `.github/workflows/` and top-level `.git*` files, plus any `protectedPaths`. The runner names the files and stops. That change needs normal review outside the runner. A protected file that changed only on the default branch does not stop a release.
4. If the merge brought something in, `install` and `setup` run again. Then the manifest's `test` command runs in the worktree and must pass. Neither may leave a tracked file changed or an untracked file behind.
5. The runner fetches again. If the default branch has moved, it goes back to step 2, at most three times in one release. Then `wt merge --no-hooks --no-remove` squashes the branch into one commit on the local default branch. Nothing is pushed yet, and the worktree is kept.
6. `git push <remote> <default>` runs as a plain fast-forward push. It is never forced, and a transient failure is retried once. A rejected push needs attention (see [Repositories](#repositories) for what happens to a clone of the runner's own); the branch is put back as it was, so approving again works. If the push still fails, the merge stays local and the runner retries only the push, every 30 seconds. The push is ordinary git, so a repository's `pre-push` hook still runs.
7. The request is marked Done, the commit is commented, and the worktree, processes and tunnel are torn down.

Releases of one repository run one at a time. `--dry-run` does steps 1 to 4, so it does merge the default branch into the request's branch, and merges and pushes nothing to the default branch.

#### When main moves

A request's branch is made from the default branch once. Before each implementation round and before releasing, the runner merges the newer default branch into it (a merge, not a rebase, with git hooks and rerere off), committing any leftover work first.

- **In a round**, the comment says how many commits came in. If the default branch cannot be updated (no network, or a checkout listed by path that does not match its remote), the round runs on the branch as it is and says so.
- **A conflict in a round** is resolved by the agent in that round. The comment names the files; check them. If markers are left, nothing is committed and your next comment continues the same merge. A conflict in a protected file is not given to the agent: merge that change outside the runner.
- **A conflict at release** withdraws the approval. The runner says so in the thread and starts a round that resolves it. Try the result and approve again.
- **A clean merge at release keeps the approval.** The tests run on the merged result. With no `test` command, nothing has tried the combination, and the release comment says so.
- **Dependencies and preview** follow: after a merge brought something in, `install` and `setup` run again and the dev server restarts. The preview link stays the same.

## SDK

The `@nooted/sdk` package adds the feedback button to your site. It is not published to npm yet, so depend on it through the workspace (`"@nooted/sdk": "workspace:*"`).

### Setup

Either paste the loader snippet from the project's settings page in the console into your `<head>`, before other scripts:

```html
<script>…</script>
```

or use the Vite plugin:

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import nooted from '@nooted/sdk/vite'

export default defineConfig({
  plugins: [nooted({ projectKey: 'pk_…', nootedUrl: 'https://nooted.example.com' })],
})
```

- `projectKey` (required): the project's public key (`pk_…`), shown on the settings page.
- `nootedUrl` (required): the Nooted server's origin.
- `release` (optional): a version string attached to every report, for example `1.4.2`.
- `inline` (optional, default `false`): inline the loader into `index.html` instead of emitting a separate file. See [Sites with a CSP](#sites-with-a-csp).

The project's allowed origins (settings page) must include the origin of your site, or uploads are refused with `403`.

### API

```ts
import { nooted } from '@nooted/sdk'

nooted.init({ release: '1.4.2', button: true }) // enable on this device and load the SDK
nooted.open()     // open the drawer to write a request
nooted.signOut()  // revoke the upload token and forget it on this device
nooted.disable()  // turn Nooted off on this device
```

- `init({ release, button })` enables Nooted on this device, loads the SDK and shows the bar (`button: false` hides it until something is being written). Call it from the app, for example only for admins. Calls before the SDK has loaded are queued.
- `open()` opens the bar's drawer, the same as the other triggers.
- `signOut()` belongs in your app's logout. The next report asks the user to sign in again.
- `disable()` clears the local flag, stops any capture in progress and removes Nooted's UI from the page.

### Enabling on a device

Nooted only runs on devices where it is enabled. Only your app enables it: call `nooted.init()` (for example for signed-in staff, or behind a feature flag) and Nooted stays on for that device across reloads. Call `nooted.disable()` to turn it off again. Nothing in the URL or the bar turns it on for the device. The one exception is a preview link opened from Nooted (see [Feedback on a preview](#feedback-on-a-preview)), which turns it on for that one tab only.

Enabling only shows the bar and turns on the triggers. Nooted records nothing in the background: nothing is recorded until a user starts a capture, and nothing is uploaded until a user writes a note and sends a report.

### Feedback on a preview

A request can have a **preview**: a running copy of the change, at its own address, that the [agent runner](#agent-runner) sets on the request. You can point at things on it and describe changes with Nooted exactly as on a normal page, and the feedback is added to **that request** as a comment instead of becoming a new request.

1. On the request page, press **Open preview and leave feedback**. It shows for a request that has an https preview and is New, In progress or Approved.
2. Nooted opens the preview in a new tab at `<preview address>#nooted=<token>`. The token is a **preview token**: it is tied to you, to that request and to that one preview address, and it lasts **4 hours**.
3. The loader on the page reads the token (it is in the part of the address after `#`, which is never sent to any server), keeps it for **that tab only**, removes it from the address bar and starts Nooted. You are not asked to sign in. The bar is shown even if the app hides it, the shake and keyboard triggers work, and the bar says that reports go to the request you are reviewing.
4. A report you send becomes a **report comment** on the request, written by you, with its own captures. Its `[n]` references mean that comment's own captures. It leaves an approval in place, and the agent sees it like any comment from a person, so it starts another review round.

What the token can and cannot do:

- It can only send reports to its request, from the preview's own address. It cannot read anything, list requests or touch another request. The project's allowed origins are not changed.
- At most **50 reports** per token.
- It stops working when the request is Done or Dismissed, after 4 hours, or when you press the button again (a new token replaces the old one). If the runner's tunnel restarts the preview address changes; press the button again.
- It does not turn Nooted on for the device or for later visits: close the tab and it is gone.
- The preview runs code the agent wrote, which could read the token from its own page. The limits above (one request, one address, 4 hours, 50 reports, no reading) are what keeps that harmless.

**Apps must use the new loader snippet** for this to work. Copy it again from the project's settings page, or generate it with `loaderSnippet(options)`. The snippet's text changed, so if the page has a Content Security Policy that allows the snippet by hash, update the hash too (`loaderCspHash(options)`; see [Sites with a CSP](#sites-with-a-csp)). Apps with the old snippet keep working as before and only lack preview mode, apart from apps that load the SDK on the preview themselves, where the SDK reads the link as well.

### Triggers

- **Shake** a phone. On iOS, the first tap on the bar asks for motion permission. If it is denied, the bar still works.
- **Ctrl+Shift+.** (Cmd+Shift+. on macOS).
- **The bar**, docked to an edge of the page.
- **`nooted.open()`** from your own menu item or help link.

### The bar

A bar named **Request a change** is docked to an edge of the page. Press its title or arrow to open the drawer, and describe the change in your own words under "What should change?". The page keeps working next to it.

- **Moving it.** Drag it by the dots or the title to any of the four edges, and along them. With the keyboard, focus the dots and use the arrow keys. On a phone it is full width, at the top or bottom. It remembers its place on the device.
- **Hiding it.** The ✕ leaves a small tab named nooted. Press the tab to get back what you hid. A pencil on the tab means that a draft is kept.
- **Escape**, with focus in the drawer, closes it and keeps the draft.

Show what you mean with captures, from the drawer or straight from the closed bar:

- **Screenshot.** Tap or click the parts of the page you mean; tap a marked part again to unmark it. The bar counts them ("2 marked"). Meanwhile taps and clicks don't reach the app, so buttons and links don't react. Scrolling still works. Choose **Done** to add the capture, or **Cancel** (or press Escape) to discard it. Choosing Done with nothing marked captures the whole page.
- **Record** starts recording at once. Use the page normally, for example to open a menu. Choose **Stop** to add the recording (it stops by itself after 60 seconds, and what was recorded is kept). **Cancel** or Escape discards it.

The draft and its captures are kept when you close the drawer, hide the bar, sign in, go to another page or reload, in the same tab. To discard a draft, clear the note and remove its captures.

While a request is on its way the bar says what is happening, and offers the one thing to do: sign in, or try again. A request sent while offline, or while Nooted doesn't answer, is saved on the device and sent by itself later. Until then you can still edit it.

Each capture puts a token such as `[1]` at your cursor in the note, so you can say "make [1] bigger". You can also type tokens by hand, but a note that mentions a capture that doesn't exist can't be sent.

Captures appear as rows with a thumbnail, "Screenshot" plus the names of what you marked (or "Whole page"), or "Recording" with its length. Select a row to see the capture large: screenshots zoom in on what you marked (**Show whole page** toggles), and recordings can be played back. The **×** on a row removes the capture and its tokens. A report holds up to 10 captures. Errors are recorded only while a recording runs.

**Known limitation:** some apps react to `pointerdown` or `touchstart` before Nooted can intercept them, so pointing at one of their elements may still trigger it. Use **Record** for those, or point at a nearby element instead.

### Privacy

Captures mask every input, textarea and select value by default. Password fields are always masked. Add a `data-nooted` attribute to change this per element:

- `data-nooted="show"` records the values inside the element (passwords stay masked).
- `data-nooted="block"` records an empty placeholder of the same size instead of the element's contents.
- `data-nooted="mask"` replaces the text of the element with `*`.

These rules apply to captures and demo clips alike. The description of a marked element never includes masked or blocked text, or input values.

### Sites with a CSP

Nooted loads its SDK from the Nooted server, and uploads reports to it. Allow the Nooted origin in your Content Security Policy. Use the directives for the way you load the loader:

- **Vite plugin, default (external loader file):**
  ```
  script-src 'self' <nooted-origin>; connect-src <nooted-origin>
  ```
- **Inline snippet:** allow the snippet by its hash. The console shows the hash, or call `loaderCspHash(options)` with the same options you passed to `loaderSnippet(options)`. Changing `release` changes the hash.
  ```
  script-src '<sha256-hash>' <nooted-origin>; connect-src <nooted-origin>
  ```
- **Nonce-based:** render the snippet with your nonce on the `<script>` tag, for example `loaderSnippet(options).replace('<script>', '<script nonce="…">')`. The loader passes the nonce on to the SDK script, so the Nooted origin is not needed in `script-src` (`'strict-dynamic'` also works). `connect-src` still needs the origin.
  ```
  script-src 'nonce-<nonce>'; connect-src <nooted-origin>
  ```

Add these to the directives your site already has. The SDK's own styles are constructed stylesheets, which a CSP does not restrict. Very old browsers without `adoptedStyleSheets` fall back to a `<style>` element, which needs `style-src 'unsafe-inline'`.

The replay player (`/sdk/v1/replay.js`) loads from the Nooted origin the first time a capture is added, not on page load. It uses the same nonce and `script-src` entries as the SDK, so nothing extra is needed there. It replays the recorded styles inline, so under a `style-src` without `'unsafe-inline'` capture previews may look unstyled. The window says so, and sending still works.

If the SDK is blocked, the console shows one `[nooted] Could not load …` warning with the bundle URL. The app keeps working.

The sign-in window needs to reach your page. `Cross-Origin-Opener-Policy: same-origin` cuts that link, so use `same-origin-allow-popups` instead. Sign-in also opens a popup, so allow popups for your site if the browser blocks it.

### Developing the SDK

```sh
pnpm dev   # server, console, the SDK runtime in watch mode, and the playground on http://localhost:4801
```

The playground needs a project key. Create `packages/sdk/.env.local`:

```sh
NOOTED_PROJECT_KEY=pk_…   # public key from the console
# NOOTED_URL=http://localhost:4800   # optional, the default
```

Add `http://localhost:4801` to the project's allowed origins, then open http://localhost:4801/ and press Enable Nooted. The playground takes `?csp=strict|nonce|missing` and `?coop=same-origin` to try the CSP and COOP cases above.

```sh
pnpm --filter @nooted/sdk test    # unit tests
pnpm --filter @nooted/sdk build   # the bundle at packages/sdk/dist, which the server serves
pnpm --filter @nooted/sdk e2e     # browser tests; see packages/sdk/e2e/README.md for prerequisites
```

## SDK HTTP contract

This is what the Nooted SDK does, and what you need to know to integrate with it or call the API yourself. Nooted's own console is not part of the SDK contract.

### Sign-in window

Open the window with `window.open` from a user gesture (a click handler), or the browser's popup blocker will stop it:

```
GET /sdk/sign-in?key=<pk_…>&origin=<page origin>
```

- `key` is the project's public key (`pk_…`), shown on the project settings page in the console.
- `origin` is the origin of the page that opens the window, for example `https://shop.example.com`. It must be a plain origin (scheme, host and port, no path, query or fragment) and must be in the project's allowed origins.
- If the user has no Nooted session, the window redirects through the identity provider and returns to the same URL.
- If the key is unknown or the origin is not allowed, the window shows an explanation and sends nothing. If the user is not a member, it shows an explanation and posts `nooted:sign-in-error` (below). In every failure case no token is sent.

The window delivers its result to `window.opener`, and only to the origin in the `origin` parameter:

```ts
// On success, then the window closes itself
{ type: 'nooted:token', token: 'nt_…', expiresAt: 1767225600000, user: { name, email } }

// When the signed-in user is not a member of the project
{ type: 'nooted:sign-in-error', reason: 'not_member' }
```

`expiresAt` is a Unix timestamp in milliseconds. If the window is opened without an opener (for example, in a new tab), it shows a message and sends nothing.

### Upload token

- The token is an opaque string beginning with `nt_`.
- It lasts **12 hours**.
- It is bound to **one user and one project**.
- It authorizes **only** `POST /api/sdk/reports` and `DELETE /api/sdk/token`. Every other API rejects it.
- The server stores only a hash of it, and the holder can revoke it at any time.

### Preview token

A preview token is an upload token tied to one request and one origin. A signed-in project member gets one from the console (`POST /api/projects/:id/feedback/:itemId/preview-token`, cookie session; the answer is `{ url, expiresAt }` where `url` is the request's preview address with `#nooted=<token>`).

- It lasts **4 hours**, is bound to **one user, one project, one request and one origin** (the origin of the preview address when it was issued), and a newer token for the same user and request replaces it.
- It authorizes only `POST /api/sdk/reports`, `GET /api/sdk/token` and `DELETE /api/sdk/token`, and only from its own origin. Every other API rejects it.
- `GET /api/sdk/token` answers `{ "expiresAt": <epoch ms>, "user": { "name", "email" } }` and nothing about the request; an ordinary upload token gets `404`.
- `POST /api/sdk/reports` with a preview token adds the report as a comment on the token's request and answers `201 { "id": "<request id>", "commentId": "<comment id>" }` (`200` with the same body for a retry of the same client report id). More than 50 reports per token get `429 { "error": "too_many_reports" }`.
- It stops working when the request is Done or Dismissed.

### Upload a report

```
POST /api/sdk/reports
Authorization: Bearer nt_…
Content-Type: application/json
Content-Encoding: gzip

<gzip-compressed JSON body: ReportPayload from @nooted/shared>
```

`ReportPayload` (defined in `packages/shared/src/report.ts`):

- `clientReportId`: UUID generated by the client (used for retries)
- `note`: 1 to 10,000 characters
- `url`: the page URL when the report was started, `http` or `https`
- `capturedAt`: positive integer, Unix timestamp in milliseconds when the report was started
- `release`: optional string, up to 200 characters
- `device`: `{ userAgent, viewport: { width, height, devicePixelRatio } }`
- `captures`: 0 to 10 captures, each with:
  - `n`: integer from 1 to 10, unique within the report. Every `[n]` token in `note` must refer to a capture in the report, or the report is rejected
  - `url`: the page URL at capture time, and `capturedAt`: Unix timestamp in milliseconds
  - `viewport`: `{ width, height }`, and `scroll`: `{ x, y }`
  - `demo`: boolean, `true` when a demo clip was recorded
  - `events`: rrweb events, at least a Meta and a FullSnapshot. The last event is the final frame. Demo clips may also contain `nooted:error` custom events
  - `marks`: 0 to 20 marked elements, each `{ nodeId, tag, role?, name?, text, selector, rect }`. `text` is at most 200 characters, and `rect` (`{ x, y, width, height }`) is in page coordinates

Unknown top-level or `device` fields are rejected, so payloads with `events`, `focus` or `recording` from before captures get `400`. Extra fields inside events are kept.

Responses:

| Status | Body | Meaning |
| --- | --- | --- |
| 201 | `{ id }` | Stored. A new feedback item with status New was created. |
| 200 | `{ id }` | A report with the same `clientReportId` was already accepted for this project. Nothing new was stored, so retries are safe. |
| 400 | `{ error: 'invalid_gzip' \| 'invalid_json' \| 'invalid_report' }` | The body is not valid gzip, not valid JSON, or fails validation. `invalid_report` includes `issues: [{ path, message }]`. |
| 401 | `{ error: 'unauthorized' }` | Missing, malformed, unknown, expired or revoked token. |
| 403 | `{ error: 'origin_not_allowed' }` | The request has an `Origin` header that is not an allowed origin for the token's project. |
| 413 | `{ error: 'payload_too_large' }` | The compressed body is over 10 MB, or it decompresses to over 100 MB. |
| 415 | `{ error: 'unsupported_encoding' }` | `Content-Encoding` is not `gzip`. |

The checks run in this order: token (401), origin (403), encoding (415), size (413), then the body (400, 201 or 200). The `Content-Type` header is not checked, but send `application/json` anyway.

### Revoke a token

```
DELETE /api/sdk/token
Authorization: Bearer nt_…
```

- `204` when the token was revoked. Revoking an already revoked, expired or unknown token also returns `204`, so the call is idempotent.
- `401` when there is no valid `Bearer nt_…` header.
- `403` when the token is known and the request has an `Origin` header that is not allowed for the token's project.

After revocation, uploads with that token get `401`.

### CORS

- Allowed origins are set per project in the console. Only the scheme, host and port are compared, so use the exact origin.
- A preview token is accepted only from the one origin it was issued for; the project's list is not used for it.
- Preflight (`OPTIONS`) requests carry no token. They succeed for any origin that is allowed on at least one project, or that is the origin of a live preview token. The real request then checks the token's own project, and that check is the one that matters.
- Responses echo the exact origin in `Access-Control-Allow-Origin` and send `Vary: Origin`. Credentials are not allowed, so send requests without cookies (`fetch` with `credentials: 'omit'`, the default for cross-origin requests).
- Requests with no `Origin` header (curl, server-side code) are not subject to the origin check.
