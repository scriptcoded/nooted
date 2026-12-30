# Design

## Context

See `proposal.md` for why. What shapes the approach:

- A report is one gzipped JSON body (10 MB compressed, 100 MB unpacked), idempotent by client report id, queued in IndexedDB when offline. `ReportPayload` is a strict object.
- The server keeps that body as a blob and parses it again for the console and MCP.
- A pasted loader snippet is fixed text in the app. It defines `init`, `open`, `signOut` and `disable` only. The runtime comes from the Nooted server and replaces the methods it knows. On a preview link the SDK loads without the app calling anything.
- The runner reaches Nooted only through MCP with an OAuth token. It reads `.nooted/preview.yml` (strict) from the main checkout and runs its commands in the worktree, so `start` and `test` already run code the agent wrote.
- The first user is Bung: its recording is JSON of at most 3 MB that its game server accepts at `/api/replays`.

## Goals / Non-Goals

**Goals:** an app adds its data with one call; one press opens it on the preview, for a person and for the agent; Nooted never interprets the bytes.

**Non-Goals:** large files, resumable uploads, several commands per item, a sandbox.

## Decisions

**`offer()` is separate from `init()`.** `init` enables Nooted on the device, so an app that calls it only when someone asks to give feedback (Bung does) would never offer anything on a preview or after a reload. `offer` only registers. It is added to the loader's method list; the npm wrapper pushes onto the loader's queue when an older snippet lacks the method. An app calling `window.nooted.offer` directly needs the new snippet.

**Unchecked by default.** The data is the app's and may be personal, so sending it is a choice. An app can pre-check an item.

**Read when checked.** At Send the person may have typed for minutes, and "the last 10 minutes" would have moved past the problem. Reading when checked also shows the size and any failure before Send. Reading unchecked items early would call the app for data nobody asked for. A person who reproduces the problem afterwards checks the box again.

**Inside the report, not a separate upload.** `files: [{ id, label, data }]` with base64 data, optional in `ReportPayload`. Retries, the queue, preview tokens and idempotency work unchanged, and there are no orphaned uploads. Base64 costs a third and gzip wins most of it back. Separate uploads would need a new endpoint, cleanup and queue changes for files of a few MB. The limits are 3 files and 5 MB together, in `REPORT_LIMITS`, so that captures still fit under 10 MB compressed.

**The server takes the files out.** Each goes to `projects/<projectId>/files/<fileId>` (removed with the project), with a row in `report_files` (`id`, `item_id`, `comment_id`, `name`, `label`, `size`, `position`, `link_path`, `link_error`). The payload is stored without them, so reading a report doesn't load them. Blobs are written before the transaction and removed if it fails, as report blobs are.

**No content type at all.** Neither the app nor the server names one. Files are always `application/octet-stream` downloads with `default-src 'none'; sandbox`, and `private, no-store`. The download name is `<item id>-<first 8 of file id>.bin`.

**The runner downloads over `GET /mcp/report-files/<id>`** with its access token. An MCP tool returning base64 would put megabytes into any agent's context that called it. The route shares the bearer check and resource of `/mcp`. The runner stops reading after 5 MB and keeps the copy, mode 0600, in its data folder under the request, never in the worktree (it would be committed), until the request is torn down.

**The manifest key.**

```yaml
attachments:
  replay:                      # the id the app offers
    open: node e2e/open-replay.ts
    timeoutSeconds: 60
```

The script reads `NOOTED_FILE`, loads it into the app at `localhost:$NOOTED_PORT` and prints, for example, `/replay.html#<id>`. It must be safe to run again for the same file.

**A path, never an address.** The preview's host name changes, and a path can't point anywhere else. Server and runner both check it, and the console builds the address from the current preview origin and checks that the origin is unchanged.

**The command runs as the preview does, with less in its environment.** Same OS user, no sandbox, cwd the worktree, `sh -c`, own process group. The script is worktree code so that it matches the change under review; that gives it nothing `start` doesn't have. It gets `agentEnv` minus the `ANTHROPIC_`, `CLAUDE_`, `AWS_` and similar credentials that function keeps for the agent. It only runs while a preview runs. Only the last 64 KB of output is held in memory. An app can add its script to `protectedPaths`.

**Opened automatically, not on request.** A button that asks the runner to run would need a channel from the server to the runner. The runner already polls, so it opens files when the preview is ready and when a request with a running preview changes. Links are cleared first, because a restarted app may have lost what was loaded.

**The agent gets the link, not the bytes.** The digest lists the files; `open_report_file` returns `http://127.0.0.1:<port><path>` for `screenshot`, and the public address. Raw recordings don't go to a model, here as with rrweb. The agent may change the path (Bung's `@seconds`) since `screenshot` already allows any page of the preview.

**"Ready" follows the preview's state.** Today that is the link status `ready`; with `preview-server-status` it is Running, and each automatic or requested restart opens the files again.

**Words on the page.** "Attached by the app: <label>, 1.2 MB", "Download", "Open on preview", "Couldn't open it on the preview" or "Opening it on the preview took too long".

## Risks / Trade-offs

- [A file is crafted to attack the script or the app] → Anyone who can send a report can send any bytes. The script and the app must treat them as input from outside; Nooted says so in the README and never parses them.
- [Loaded data is on a public preview address] → The address is random and short-lived, and the app decides what it shows. Don't offer data that must not leave the team.
- [Instructions hidden in a file reach the agent through the screen] → Same as report text: the agent's rules call it data, and it has no tool to approve or release.
- [The command can read what the runner's user can, including the runner's Nooted tokens] → Already true of `start` and `test`. `runner-container` is where this is narrowed.
- [An app's `get` blocks the page without returning] → The timeout can't interrupt synchronous code. Documented.
- [Blobs grow] → 5 MB per report, only from signed-in members. Project retention isn't enforced today for anything.
- [A file fits the file limit but not the report limit] → The SDK checks the compressed size before sending.

## Migration Plan

The migration only adds a table. Update server (which serves the SDK) before apps call `offer`. Update the runner before a repo adds `attachments` to its manifest: an older runner rejects the unknown key and starts no previews. Going back to an older server is safe for stored data, but it refuses queued reports that carry files. The user restarts their dev server and runner.

## Open Questions

None that block. Defaults above that the owner may want to change: unchecked by default, the 3-file and 5 MB limits, files kept as long as the project, and no way to delete one.
