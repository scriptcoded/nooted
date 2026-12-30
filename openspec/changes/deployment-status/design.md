# Design

## Context

See `proposal.md` for why. What shapes the approach:

- `release.ts` returns the pushed commit in the `released` outcome. The orchestrator only quotes seven characters of it in a comment, then tears the request down, so the commit is kept nowhere.
- A release is a squash-and-rebase merge, so the commit on the default branch is new. A deployed app usually runs a later one, so comparing hashes would not work.
- `.nooted/runner.yml` is read from the committed default branch and is a protected path, so a change made by the agent cannot alter it through a release.
- `request-status.ts` already takes `deployment: { release, devLive, productionLive }`. Nothing passes it.
- The runner polls Nooted every 5 s. `clones.refreshDue()` shows the pattern for slower work that `tick()` starts without waiting.

## Goals / Non-Goals

**Goals:** say "live" only when the app itself says which commit it runs.

**Non-Goals:** watching CI or the cluster; knowing whether a later commit undid the change.

## Decisions

**The app answers with a commit.** `GET <url>` gives `200` and `{"commit": "<full hash>"}`. A tag or release name is not accepted: it can move, and resolving it adds a second lookup. The URL is requested exactly as configured, with no parameter added. The app should send `Cache-Control: no-store`, and whatever is in front of it must not cache the URL. The URL must be reachable from the runner without signing in.

**Settings live in the repo.**

```yaml
deploy:
  release: github_release   # or push_to_main
  dev: https://bung-dev.nihlen.io/version
  production: https://bung.nihlen.io/version
```

The URLs belong to the app, are versioned with it, and need no server settings or screen. The release model is here too, so it is never guessed. The old-style `projects[]` entry gets no such key.

**What Bung needed** (an example; done in its commit `dac1ff0` on 2026-12-30, `deploy` not yet added to its `runner.yml`). It has `/health` answering `ok`, and no commit: the image's `RELEASE` is the tag name for a GitHub release and the hash for a push to `main`. It would pass `COMMIT=${{ github.sha }}` as a second build argument and serve it at `/version`. For a `release` event GitHub documents `GITHUB_SHA` as the last commit in the tagged release, so the same line works for both.

**The server holds all state.** One table `deployments`: `item_id` (key, cascades), `merge_commit`, `merged_at`, `release` (null until first reported), `dev_live`, `dev_live_at`, `production_live`, `production_live_at`. A table of its own keeps it apart from status and `updated_at`. The runner asks `list_deployments`, compares and reports, so it remembers nothing across restarts and a lost state file loses nothing.

**Permission is `feedback.collaborate`.** The runner has it. It already covers claims of the same weight (preview link, activity). `list_deployments` needs `feedback.read`. A server URL or new scope would add nothing.

**The moment "live on dev" happens** is the report that sets `dev_live_at` while `production_live` is false after it. The repo function does this in one transaction and returns `{ firstDevLive, firstProductionLive }`; `discord-notifications` hooks in there. A reopened and newly merged request gets a new record, so it can happen again for the new change. A `push_to_main` project has no dev event, only the production one.

**Current value and first time are separate.** `dev_live` and `production_live` follow the latest answer, so a rollback by deploying an older commit shows. The `_at` times stay.

**Checking ends 7 days after production.** `list_deployments` returns records where `production_live` is false or `production_live_at` is less than 7 days old. So a rollback in the first week is seen, and after that the answer is final. A record rolled back within the week stays listed until it is live again. Records that never reach production (or whose project names no production URL) stay, up to the newest 200; the cost is still one request per URL per minute.

**One minute, fixed.** No setting. A URL is read once per round however many requests wait. The checker is its own module, started from `tick()` and skipped while a round is still running. It uses no model, so a usage pause does not stop it.

**Ancestry.** `git merge-base --is-ancestor <merge> <deployed>` in the project's repo: exit 0 included, 1 not included, anything else an error (git's documentation). The deployed hash is checked to be hex before it reaches git. On an error the runner runs `git fetch <remote>` under the repo lock (it moves no local branch), at most once per 5 minutes per repo, and tries again next round. Results are cached per pair of commits.

**URL restrictions.** `https` only, no user info, no redirects, 10 s, 4 KiB, no extra headers. Private addresses are allowed, since the home cluster may use them: the URL comes from a committed, protected file of a repo whose Nooted origin the owner trusts. The body is never passed on; only booleans reach the server.

**Failures keep the last known value.** A log warning once per problem. A 404 is expected until an environment runs a version that has the URL (production, until its next release), so it is logged as information, not as a warning. Nothing in the console, so a wrong URL shows only as "Merged" (or for `push_to_main`, "Merged, releasing to production") that never moves. That is why the README says to check the log.

**Reporting the merge survives a failure.** The tracked request keeps `unreportedMerge` in the state file. The existing Done retry (`set_done_pending`) is widened: it records the merge and then sets Done, and the tombstone is not removed merely because the request already reads Done.

## Risks / Trade-offs

- A `git revert` keeps the merge in history, so the request still reads as live.
- While the runner is off, the console shows the last known value, and an environment that had a change only during that time is missed.
- During a rolling update a URL may answer old and new in turn. The shown value may flip for a minute; the event happens once.
- A project that rewrites its default branch after a release will never see that merge as included.

## Migration

Server first, then the runner, then `deploy` in a repo's `runner.yml` (an older runner rejects the unknown key and skips the repo). No backfill.
