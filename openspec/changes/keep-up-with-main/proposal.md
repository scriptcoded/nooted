# Proposal

## Why

A request's branch is made from `main` once and never updated. With two people, `main` moves while a request is being discussed, tried and tested. Today the runner then does one of two things:

- **No conflict:** `wt merge` rebases onto the new `main` and pushes. The tests ran on the old base, so nobody has run the combination.
- **Conflict:** the release stops with a comment. The agent may not run `git merge` or `git rebase`, so it cannot fix it. When the branch had several commits, `wt merge` has already squashed them, so the branch no longer ends at the reviewed commit and the next approval is refused too.

## What Changes

- Before each implementation round and before releasing, the runner merges the project's `main` into the request's branch.
- A conflict found in a round is resolved by the agent in that round. A conflict found at release withdraws the approval, says so in the thread and starts such a round by itself. The person tries the result and approves again.
- A clean merge keeps the approval. The tests then run on the merged result. The release gate accepts the reviewed commit plus clean merges of `main`, and nothing else.
- When a merge brought something in, the runner runs `install` and `setup` again and restarts the dev server, keeping the preview link.
- If `main` moves during the tests, the runner brings it in and tests again. Releases of one repository run one at a time.
- The worktree is kept until the push has succeeded, so a failed release can be approved again.

Not in this change: updating a branch while nobody works on it, warning about conflicts before approval, pushed branches, pull requests, and changes to the console.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runner-release`: the gate, the tests and the merge work on the branch with `main` in it.
- `runner-workflow`: `main` is brought in before each round, the agent resolves conflicts, and a stop halfway is continued.

`feedback-approval` does not change: the runner's comment already withdraws an approval, as any agent comment does.

`runner-release` also has deltas in `repo-local-runner-config` and `runner-managed-clones`. Archive those first.

## Impact

- `apps/runner` only: git helpers, release, orchestrator, worktree merge (`--no-remove`), turn prompt, three optional fields in the state file.
- No server, web or SDK change, no migration, no new dependencies.
