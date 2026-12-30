# Proposal

## Why

Some bugs can't be shown with a screenshot or a recording of the page, but the app itself has the data: Bung keeps the last minutes of a game and can replay them. A report has no way to carry it, and neither a person nor the agent can open it on the preview.

## What Changes

- The embedding app can offer up to 3 labelled items. The report bar shows each with a checkbox, unchecked unless the app says otherwise. A chosen item's data is read when it is checked and sent with the report, at most 5 MB together.
- Nooted stores each as an opaque file. It never reads the contents, and contains nothing specific to any app.
- Project members can download a file from the request page.
- `.nooted/preview.yml` can name, per item, a command that opens such a file on the running preview and prints a path on it. The runner runs it and stores the path, and the request page shows "Open on preview".
- The agent sees the files in the request's digest and gets a tool that returns the link, so it can take screenshots of it. It doesn't get the file's contents.

Not in this change: files added by people by hand, previews of a file's contents, uploading separately from the report, deleting or expiring files, links for agents connected without the runner, and sandboxing the command (see `runner-container`). The app's own part (offering the item, writing the command) is made in the app's repo.

## Capabilities

### New Capabilities

- `sdk-report-files`: how an app offers items, and what the report bar does with them.
- `report-files`: storage, limits, who may read a file, and its link.
- `runner-report-files`: the preview command and its contract.

### Modified Capabilities

- `report-ingestion`: the stored report no longer holds the file data.
- `mcp-server`: the digest lists files, and two tools for the runner.
- `mcp-authorization`: an access token also downloads files under `/mcp`.
- `runner-agent-session`: a fourth session tool.
- `request-page`: files in the thread. This capability is introduced by `quiet-ui`, so archive `quiet-ui` before this change.

## Impact

- `packages/shared`: `files` in the report schema and its limits.
- `packages/sdk`: `nooted.offer`, the loader's method list, drawer, draft store, send code.
- `apps/server`: migration with the next free number (table `report_files`), ingestion, console and MCP routes, digest.
- `apps/runner`: manifest key, running the command, Nooted client, session tool.
- `apps/web`: files under a report.
- No new dependencies. No new OAuth scope. An app with a pasted loader snippet needs the new snippet to call `window.nooted.offer` before the SDK has loaded.
