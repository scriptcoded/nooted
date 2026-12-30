# Tasks

## 1. Clones

- [x] 1.1 Accept git addresses in `config.repos`: parse, normalize, dedupe and reject secrets, unknown transports and leading `-`; verify with `config.test.ts` cases, including that a rejected secret is not in the message
- [x] 1.2 Add `clones.ts` with slug and path, `isManaged`, clone through a temporary name, throttled update (fast-forward only), per-repo lock and the push and identity checks; verify with `clones.test.ts` against real git repos over `file://`: first clone, reuse, leftover temporary folder, failing address, update when behind, no change when ahead or diverged, read-only remote, missing identity

## 2. Using them

- [x] 2.1 Resolve addresses to paths in `projects.ts`, report "not cloned yet" and clone errors as skips, and skip a second repo for the same project; verify with `projects.test.ts`
- [x] 2.2 Fast-forward a managed repo in `prepareRepo` and still refuse for a checkout listed by path; verify with `worktree.test.ts` for both
- [x] 2.3 Take the lock around worktree creation and around merge and push, and recover a managed clone after a rejected push; verify with `release.test.ts`: saved reference, clone equals remote, request needs attention, network failure keeps the commit, a checkout listed by path is untouched
- [x] 2.4 Wire it up in `runtime.ts`, `orchestrator.ts` (update from `tick` without waiting) and `cli.ts` (clone before the banner, `init` refusal, read-only commands never clone); verify with `orchestrator.test.ts` and `cli.test.ts`
- [x] 2.5 Update the README's "Agent runner" (config, files on disk, switching from a path, credentials) and verify the example config loads with `loadConfig`

## 3. Integration

- [x] 3.1 Add an end-to-end test that starts from an address only: clone, `.nooted/` pushed later, teammate's push, request released to the remote; verify it passes together with the existing runner e2e tests
- [x] 3.2 Run the workspace type check and all runner tests; verify all pass

## Workflow follow-up

- Archive `repo-local-runner-config` before this change, since both change the same `runner-setup` requirement.
