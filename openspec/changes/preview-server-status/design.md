# Design

## Context

See `proposal.md` for why. What the code does today:

- `feedback_items.preview_status` is `connecting`, `ready`, `unreachable` or null, set through `set_preview_url`.
- `startPreview` watches the `start` process only until it is ready. A later exit is not seen, `l.proc` stays set, and `startPreview` then answers "ok". The link stays `ready`.
- `failPreview` and `shutdown` don't tell the server, so it keeps the last URL and status.
- The runner runs one job per request. While a turn runs, `decide` is not called for that request.
- The runner polls `list_changes` every `pollIntervalMs` (5 s), which only returns items with newer activity.
- `ask_restart` posts a comment, which in review starts an implementing turn and a round.
- The preview link already exists while the agent implements, and the page offers it then.

## Goals / Non-Goals

**Goals:** one state that is true within about a minute; a restart that costs no agent turn.

**Non-Goals:** process supervision beyond one request's dev server; log storage; uptime history.

## Decisions

**One state, in its own table.** `request_previews` (item id, state, reason, since, reported_at, restart_asked_at, log) replaces `preview_status`. The URL stays on `feedback_items`. A separate table, like `agent_activity`, lets heartbeats leave the request's activity time alone. The migration copies `connecting` to starting, `ready` to running and `unreachable` to crashed. The old column is left unused so that going back is safe.

**Old reports map onto the new states.** `set_preview_url` with `connecting`, `ready` or `unreachable` writes the same table, without `reported_at`, so it never ages. Without a status it clears the state, as it does today. There is no second link status anywhere.

**The six states.** No row and no URL is Not started yet. A link with no row is shown as a link only. "Running" means the server is up and, when it was published, the address answered. An address that never answered is Crashed, because nobody can use it; the slow probe still turns it into Running.

**Stopped** is what the runner reports when it shuts down or doesn't bring a preview back, and what is shown when its reports stop (60 s, as for activity). A quick tunnel could outlive a killed runner; it is still shown as Stopped.

**Crash = the process exits, or three silent checks.** The check covers a wrapper such as `pnpm` that stays alive after the server died. Errors answered over HTTP are the app's business, and while the agent edits they are normal. A request is at worst about a minute late for a hang, at once for an exit. The public address is not checked again after it has answered.

**Three automatic restarts in 10 minutes.** A one-off crash (memory, a bad hot reload) then needs nobody. More than that is a real fault. The count is in memory. A person's restart resets it; the agent's doesn't, so an agent can't loop.

**A restart keeps the slot, worktree and tunnel.** Only `requires` and `start` are run, so the address stays the same and open tabs survive. The tunnel is reopened only if the address itself was the problem. Without a slot (after a failed start or a runner restart) it is a full start, with `install` and `setup`.

**A crash is not "needs attention".** `attend` posts a comment, which would withdraw an approval and ask for a reply although the change itself is fine. The first start of a preview keeps today's behaviour. A restart also doesn't resume a request that needs attention, since that would start an agent turn and use the plan; "Try again" still does that.

**Restarts run beside the job queue.** A per-request preview queue serialises start, restart and stop. The restart check is made in `tick` for every tracked request, whether or not a job runs. Stopping kills first and then waits, so a teardown isn't held up by a `ready` timeout.

**The request reaches the runner through the poll.** `POST …/feedback/:itemId/preview/restart` stores the time and bumps the item's activity time, so the next `list_changes` returns it, about 5 s at most. No new connection to the runner, and no new tool to poll. The runner remembers the time it handled (`handledRestartAt` in its state file) and reports `restarting`, which clears the request.

**A pause doesn't stop restarts.** They use no agent time (see `pause-and-models`).

**Offline means refused, not queued.** A restart that happens hours later surprises more than it helps, and a returning runner starts review previews by itself.

**Who may restart: whoever can see the project**, matching "friend has full power". Not preview tokens, which agent-written code on the preview can read, and not over MCP.

**Log lines go to admins only.** Dev server output can contain secrets. The runner keeps the last 40 lines in memory, removes its own tokens with the existing redactor and terminal colour codes, and sends them only with a crash. That cannot recognise the app's secrets, so only instance admins get them, one set per request is kept, and the digest leaves them out. The agent gets them from `restart_preview`; it runs in the worktree and could read the same things anyway, but the prompt tells it not to post them.

**The page.** `requestStatus` takes `preview: { state, reason, restartable } | null` in place of `previewStatus`. Restart preview is the box's main action only in review; elsewhere it is a quiet button next to the state. State is always in words. The sidebar is unchanged.

## Risks / Trade-offs

- [The restart request bumps the activity time, so the request moves up in lists] → It is something a person did to the request.
- [A dev server busy for over half a minute is taken for hung] → Three checks with 10 s each; a false restart keeps the address and costs seconds.
- [Run without `install`, a restart fails after the agent added a dependency] → The agent installs in its turn already; the log shows the error.
- [Running restarts while the agent tests or screenshots] → The tool waits for the server; a failed screenshot can be retried.
- [Restart races an approval] → The server refuses Approved; an approval that arrives during a restart finds the same URL, and the runner publishes no new one for an approved request, as today.

## Migration Plan

Update the server first, then the runner. An old runner on a new server maps to Starting, Running and Crashed, with no restart button. A new runner on an old server works as today. The user restarts their dev server and runner.

## Open Questions

None that block. Choices to confirm: admins-only log lines, 3 restarts in 10 minutes, restart for members.
