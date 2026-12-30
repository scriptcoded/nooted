# Tasks

## 1. Report format and storage

- [ ] 1.1 `files` in `ReportPayload` and the file limits in `REPORT_LIMITS`; verify in `report.test.ts` with each rule in `report-files`, including bad base64 and repeated ids
- [ ] 1.2 Migration with the next free number (`report_files`), registered in `migrate.ts` and `schema.ts`; verify in `migrate.test.ts` that existing data survives
- [ ] 1.3 Both ingestion paths (new request, preview follow-up) store the files and a payload without them; verify in `ingest.test.ts` identical bytes, unchanged blob without files, retry, concurrent retry and no leftover blobs after a failure, and that project deletion removes the files

## 2. Server access

- [ ] 2.1 Request detail returns each report comment's files, and the console download route with its headers; verify in `routes.test.ts` with a member, a non-member, an upload token, another request's file id and an HTML file
- [ ] 2.2 `GET /mcp/report-files/:id`; verify in `mcp.test.ts` with no token, a token without `feedback.read`, another project and a valid one
- [ ] 2.3 `list_report_files` and `set_report_file_link`; verify in `mcp.test.ts` with every refused path, clearing, scopes, and that approval and `updatedAt` don't change
- [ ] 2.4 Files in the digest; verify in `digest.test.ts`, including a label with backticks and headings

## 3. SDK

- [ ] 3.1 `nooted.offer` in the npm wrapper, loader and runtime, with validation; verify in `index.test.ts` and `loader.test.ts`, including an older snippet, a call before loading and a disabled device
- [ ] 3.2 Checkboxes in the drawer: reading, timeout, failures, sizes; verify in an SDK browser test for each scenario of "Choosing items", "Reading an item", "Slow or failing items" and "Size in the bar", by keyboard and at 390 px
- [ ] 3.3 Chosen files in the draft store and the payload, rebuilt when they change; verify in `payload.test.ts` and a browser test with reload, offline queue and preview mode

## 4. Request page

- [ ] 4.1 Files under reports, with Download and "Open on preview"; verify in `request-page.spec.ts` for every scenario of "Files under a report", and look at the pictures from `SHOTS=<dir>` in light and dark

## 5. Runner

- [ ] 5.1 `attachments` in the manifest schema and in the `init` prompt's description of it; verify in `manifest.test.ts` and `prompt.test.ts`
- [ ] 5.2 Running the command: download, environment, output, timeout; verify with real `sh` commands in a new test file, covering success, noise before the path, a full address, exit 1, a hang with a child process and the scrubbed variables
- [ ] 5.3 Nooted client (list, set, download) and opening files on preview ready and on new reports; verify in `nooted-client.test.ts` and `orchestrator.test.ts` with restart, follow-up report, failure and teardown (command stopped, copy removed)
- [ ] 5.4 `open_report_file`, its entry in `SESSION_TOOLS` and a line in the system prompt; verify in `tools.test.ts` with each refusal and in `prompt.test.ts`

## 6. Together

- [ ] 6.1 README: `offer`, the manifest key, the script contract and the two MCP tools, saying that files are untrusted; verify the example against the schema
- [ ] 6.2 Run `pnpm typecheck`, all unit tests and the SDK's browser tests; all pass
- [ ] 6.3 With the user's server and runner restarted by the user, and the demo or the user's app offering an item: send it, open it on the preview from the request page, and see the agent attach a screenshot of it

## Workflow follow-up

- Archive `quiet-ui` before this change.
- `preview-server-status` also modifies "Session tools" (it adds `restart_preview`). Whichever is archived second must list both tools.
- In the app's repo (for Bung): take the new loader snippet, call `offer` at startup, add the open script and the `attachments` key, and check that the replay page works from a saved file.
- `preview-server-status` also modifies "Session tools" in `runner-agent-session`. Whichever is archived second must first update its copy to include the other's tool.
