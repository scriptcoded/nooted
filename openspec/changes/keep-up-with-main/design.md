# Design

## Context

See `proposal.md`. What the code does today:

- `startWorktree` runs `prepareRepo` (fetch; a clone of the runner's own is fast-forwarded; a checkout listed by path must already equal the remote) and branches from the default branch. Nothing updates the branch afterwards.
- `release.ts`: gates (approved, no turn, tip equals `reviewedSha`, clean), `prepareRepo`, protected paths from `merge-base..tip`, `test` in the worktree, then `wt merge` under the repo lock, then push. The lock is not held during tests.
- `wt merge` squashes, rebases, fast-forwards local `main` and removes worktree and branch. On a conflict it has already squashed when `git rebase --abort` runs, so a branch of several commits ends at a new commit (checked with wt 0.83.0).
- Every runner comment is an agent comment, so it withdraws an approval. After a release that stops, the request is therefore In progress, and the status change wakes it from needs-attention.
- A rejected push comes after `wt merge` has removed the worktree. The merged commit is kept under a ref, but approving again is refused for want of a worktree.
- `startPreview` runs `install` only for a fresh worktree and always opens a new tunnel.

## Goals / Non-Goals

**Goals:** nothing is pushed that was not tested as it will be on `main`; a conflict ends with a result the person can try; a kill at any point loses nothing.

**Non-Goals:** keeping idle branches up to date; judging whether a clean merge changes the meaning of a change; anything on the server.

## Decisions

**Merge `main` into the branch, don't rebase.** The reviewed commit stays in the history, so the commit ids in the thread stay true and the gate can be checked from git alone. A conflict is resolved once, not once per commit, and an open merge is plain files the agent can edit; finishing a rebase needs commands it may not run. `main` stays linear: with `main` already in the branch, `wt merge` squashes to one commit on top of it (checked with wt 0.83.0).

**The agent resolves, the runner commits.** The agent's tools do not change. The merge runs as `git -c core.hooksPath=/dev/null -c rerere.enabled=false merge --no-edit <sha>`: hooks would run outside the runner's control, and a remembered resolution would look like a clean merge. The conflicted paths are stored as `conflictPaths`, because `git add` by the agent clears git's own list. Before committing, those files are searched for lines starting with `<<<<<<<` or `>>>>>>>`. `snapshotCommit` must also commit when a merge is open and nothing differs from `HEAD`.

**The gate is derived, not remembered.** Walking first parents from the tip to `reviewedSha`, each commit must have two parents, the second an ancestor of the default branch, and the tree of `git merge-tree --write-tree <p1> <p2>`. `reviewedSha` is not moved by a release. So a killed release needs no record, and a hand-edited merge cannot pass. A merge with a resolved conflict fails this check and passes only as the reviewed commit of its own round.

**The merge and its check are made to agree (tried on git 2.56.1).** A comparison with `merge-tree` recognises an untouched clean merge, also with renames on either side, a second merge and a criss-cross history, and rejects an added edit, a dropped side and a resolved conflict. Two things could make the two differ, and both are fixed: the merge always uses `--strategy=ort` (`pull.twohead` can pick another), and `merge-tree` runs with `--attr-source=<first parent>`, because a merge reads `.gitattributes` from what was checked out, not from the result. Both also run with `merge.renormalize=false`. git before 2.41 has no `--attr-source` (the planned container image has 2.39); there the check reads the worktree's attributes, which only differs when a merge changed `.gitattributes`. Run on 2.39.5, the git tests pass except one: after `main` removes a `merge=union` attribute, the runner's own clean merge is refused. Every difference found makes the gate refuse a merge, never accept an edited one.

**A clean merge keeps the approval (owner to confirm).** This is the agreed rule. The protection is the test run on the merged result, plus the gate above. It holds too when there is no `test` command and when both sides changed the same file; the release comment then says that the combination was not tested, or names the shared files.

**A conflict at release starts its round by itself (confirmed 2026-12-30).** The person asked for a release, so stopping to ask whether to resolve would only add a step. It costs an agent turn, under the usual cost limit. The release first tests with `merge-tree`, so a conflict never leaves the worktree half merged. The orchestrator gets a new release outcome `conflict`, sets the phase to implementing, comments and sets In progress. Test or install failures start no round: as today, a comment does.

**Reinstall whenever anything came in (owner to confirm).** The runner cannot know which files matter to an app without being told, so `install` and `setup` both run again. `setup` is already run again after a restart, so it must be repeatable. A `needsInstall` flag is saved before the merge and cleared after both succeed. Only the dev server is stopped; `startPreview` opens a tunnel only when there is none. In a conflicted round the running server is left alone during the turn.

**Failure to update `main` does not stop a round (owner to confirm).** A round without it is still useful, and the release requires it. A checkout listed by path that is behind its remote therefore skips it until someone updates it.

**One release per repository at a time.** A second lock, held for the whole release, separate from the repo lock so that new requests can still start. Only pushes from outside can then move `main` under a release. Inside the repo lock, `prepareRepo` runs again and its tip is compared with the one brought in; three rounds of this are the limit.

**Keep the worktree until the push succeeds.** `wt merge --no-remove`; teardown already removes worktree and branch. The branch tip is saved as `preMergeTip` before `wt merge` squashes it. After a conflict, a rejected push or a kill, the branch is reset to it (only with a clean worktree). A rejected push otherwise behaves as `runner-managed-clones` says, and approving again now works. In a checkout listed by path, local `main` keeps the commit, as today.

**Other changes.** A conflict round is an agent turn like any other: pause and usage limits (`pause-and-models`, `usage-limits`) hold it, and `main` is merged only once the turn may start. With `preview-server-status`, the reinstall runs in its per-request preview queue, and its crash detection must not restart a dev server stopped for it. Whichever is built second adjusts.

**A release killed between the squash and the end** is settled first: when the branch is clean, holds exactly the content of `preMergeTip` and its tip is on the remote's default branch, the change was pushed and the request is released; otherwise the branch is put back. "Put back" happens only when the index and the files are exactly `preMergeTip`'s content, which also covers a kill halfway through the squash.

**The approval is read again before merging.** Three test runs can take half an hour, so a person's withdrawal in that time counts.

**A conflicted round with no server running** (after a restart) starts none before the turn, as the files hold markers; the agent then works without a preview, and it starts after the commit.

**A release killed before its clean-up** used to leave nothing behind, as `wt` had removed the worktree. Now a `done` request that still has one is torn down.

**Dry run** brings `main` in and tests, like a release, and merges and pushes nothing.

## Risks / Trade-offs

- [A clean merge breaks something no test covers] → Accepted with the agreed rule. The release comment names files both sides changed.
- [The agent resolves wrongly] → It is a round: the person tries it and approves again.
- [A conflict without markers, such as a deleted or binary file] → The marker check cannot see it. The prompt lists the files, and the comment asks the person to check them.
- [`main` itself fails the tests] → Every release is refused until `main` is fixed; the thread shows the output.
- [`install` rewrites a tracked file] → The release stops and names it. The repository should use a non-writing install, such as `npm ci`.
- [A kill during a git command leaves `index.lock`] → The next git command fails and the request needs attention with git's message, as today.
- [Slower releases] → One `install` and, when `main` moved, one more test run.

## Migration Plan

No migration. The three state fields (`needsInstall`, `conflictPaths`, `preMergeTip`) are optional, so state version 2 stays and an older runner ignores them. The user restarts the runner.
