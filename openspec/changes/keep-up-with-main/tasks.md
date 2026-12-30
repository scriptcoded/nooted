# Tasks

## 1. Git helpers

Tests use real repositories, as `git.test.ts` does.

- [x] 1.1 Merge the default branch into a worktree (hooks and rerere off), reporting nothing new, merged with the commit count and shared files, or conflicted with the paths; plus a check without touching the worktree; verify in `git.test.ts`, including that a hook does not run and a recorded rerere resolution is not used
- [x] 1.2 `isApprovedTip(tip, reviewed, main)` as in the design; verify in `git.test.ts` for the reviewed commit, one and two clean merges, a normal commit on top, a merge with an added edit, a resolved conflict and a second parent that is not on `main`
- [x] 1.3 `snapshotCommit` commits an open merge; a marker check over given paths; verify in `git.test.ts`, including a resolution equal to `HEAD`
- [x] 1.4 `worktrees.merge` passes `--no-remove` and no longer reports removal; verify in `worktree.test.ts` with the real `wt`, with a merge of `main` already on the branch giving one new commit and the worktree still there

## 2. Release

- [x] 2.1 Bring `main` in before tests, use the new gate, compute protected paths against the brought-in commit, run `install` and `setup` when `needsInstall`; verify in `release.test.ts`: clean merge keeps approval, only-the-combination fails, no test command, protected file changed only on `main`, and by the request
- [x] 2.2 `conflict` outcome with the paths and an untouched worktree; verify in `release.test.ts` with a two-commit branch whose tip stays the reviewed commit, and in dry run
- [x] 2.3 Release lock per repository, fetch and compare before merging with three tries, second clean and tip check; verify in `release.test.ts` with a push made by the test command once, every time, two concurrent releases, and a test that writes a file
- [x] 2.4 `preMergeTip` and restoring the branch after a conflict, a rejected push or an interrupted squash, never over uncommitted work; verify in `release.test.ts` that approving again after a rejected push releases, in a clone of the runner's own

## 3. Rounds

- [x] 3.1 Before each implementing turn: fetch, commit leftovers, merge, or continue an open one; say in the closing comment what came in or why not; verify in `orchestrator.test.ts`, including offline and nothing new
- [x] 3.2 Conflict prompt for the turn, marker check and merge commit after it, abort and needs-attention for protected files; verify in `orchestrator.test.ts` and `prompt.test.ts`: resolved, left unresolved then continued, protected
- [x] 3.3 `needsInstall`: stop the dev server only, `install`, `setup`, restart, tunnel reused; verify in `orchestrator.test.ts` that the preview URL is unchanged, a failing install is a failed preview, and a conflicted round installs after the commit
- [x] 3.4 Handle the `conflict` outcome: comment, In progress, start the round; verify in `orchestrator.test.ts` against the fake Nooted that the approval is gone, nothing is released, and approving again releases

## 4. Whole flow

- [x] 4.1 In `e2e.test.ts`: two requests change the same line and are approved together; the first is released, the second goes through a conflict round and is released after a new approval
- [x] 4.2 Recovery after a kill with a conflict open, during `install`, after the merge of `main` and after the squash; verify in `orchestrator.test.ts` by building each state and starting a new orchestrator
- [x] 4.3 README: what the runner does when `main` moves, and that `install` must be repeatable and must not rewrite tracked files; verify by reading it against the spec
