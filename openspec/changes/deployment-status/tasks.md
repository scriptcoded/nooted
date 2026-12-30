# Tasks

## 1. Server

- [x] 1.1 Migration (next free number) and schema for `deployments`. Verify: migration test creates it, and deleting an item removes the row.
- [x] 1.2 Repo functions: record a merge, set deployment (returning `firstDevLive` and `firstProductionLive`), list watched, remove on a change away from Done. Verify: repo tests for every scenario of "Merge commit is kept" and "First time live", and the 7-day and 200 limits.
- [x] 1.3 MCP tools `record_merge`, `set_deployment`, `list_deployments` with structured output. Verify: MCP tests for the scenarios of "Deployment tools", including unchanged `updated_at`.
- [x] 1.4 `deployment: { release, devLive, productionLive } | null` in the item list and detail, only for Done with a release model. Verify: route tests; the detail's ETag changes when a value does.

## 2. Runner

- [x] 2.1 `deploy` in `repo-config.ts`, carried on the resolved project. Verify: config tests for each rule of "Deployment settings".
- [x] 2.2 Nooted client methods and the fake Nooted's three tools. Verify: client tests against the fake.
- [x] 2.3 Checker module: fetch and validate the version answer, ancestry with throttled fetch, report differences, log each problem once. Start it from `tick()` without waiting, once a minute, skipping if still running. Verify: tests with an injected `fetch` and clock and a real git repo, covering "Version URL answer", "Inclusion by ancestry", "Failed checks change nothing" and "Checking".
- [x] 2.4 Report the merge in the `released` path, keep `unreportedMerge`, widen the Done retry. Verify: orchestrator tests for "Nooted unreachable", restart in between, dismissed meanwhile, and dry run.

## 3. Console and docs

- [x] 3.1 Pass `deployment` to `requestStatus` in the sidebar and request page. Verify: `request-status` tests for the combinations of release model and values; Playwright seeds a dev-only and a production request and finds both groups and titles, and a change shows without reload.
- [x] 3.2 README: the `deploy` settings, what an app must serve, the three tools, the update order, where check errors are logged. Verify: the example parses with the settings schema.

## 4. Check

- [x] 4.1 Typecheck and all tests pass. Verify: run them.
- [ ] 4.2 With the user: point a project at a real version URL, release a request and see it move to "On dev only" and then "In production". Verify: by the user in the console.
