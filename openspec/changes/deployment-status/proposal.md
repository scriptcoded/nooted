# Proposal

## Why

After a request is merged, Nooted only says "Merged". Whether the change can be tried on dev, or has reached production, has to be found out by hand. The status wording and the sidebar groups for this exist, but nothing reports deployments.

## What Changes

- An app serves a version URL per environment that answers with the commit it runs. `.nooted/runner.yml` names the URLs and how the project releases (`github_release` or `push_to_main`).
- The runner reports the merge commit of each release to Nooted, which keeps it.
- Every minute while something is waiting, the runner reads the version URLs and uses git ancestry to tell whether each merge is included. It reports what changed.
- Deployment is stored apart from status. The request page and the sidebar show it with the existing wording and the groups "On dev only" and "In production".
- The server records the first time a request is seen live on dev and in production, once per merge. `discord-notifications` uses that moment.

Not in this change: requests merged before it or marked Done by hand (they keep "Merged" or "Done"), noticing a `git revert`, deployment in the old list screen or in the agent's digest, showing check errors in the console, webhooks from CI, sending notifications, and adding the version URL to any app.

## Capabilities

### New Capabilities

- `deployment-status`: what Nooted keeps about a merged request's deployment, who may report it, and how the console shows it.
- `runner-deployment-check`: the version URL, its configuration, and how the runner checks and reports.

### Modified Capabilities

None. The wording in `request-status` (from `quiet-ui`, which is archived first) already covers both release models.

## Impact

- `apps/server`: a migration (the next free number), a `deployments` table, three MCP tools, `deployment` in the item list and detail.
- `apps/runner`: `deploy` in `.nooted/runner.yml`, a checker, the Nooted client, the release outcome, the fake Nooted.
- `apps/web`: passes `deployment` to the existing status module.
- `README.md`. No new dependencies or permissions. Update the server before the runner, and the runner before adding `deploy` to a repo.
- Each app that wants this needs a version URL; without one nothing changes for it.
