# Design

## Context

See proposal.md for why. What shapes the approach today:

- Everything downstream takes a repo **path** (`ResolvedProject.repo`, `RequestSettings.repo` in the state file, worktrees, manifest, release).
- `orchestrator.tick()` calls `projects.resolveAll()` every poll (5 s). It is offline on purpose: settings come from the remote-tracking branch, and "the caller fetches". The only fetch is in `prepareRepo`, when a request starts or is released.
- `prepareRepo` refuses when the local default branch differs from the remote's. That protects a person's checkout.
- `loadManifest` and `NOOTED.md` are read from the main checkout's **working tree**, so moving only the ref is not enough.
- `wt merge` moves the local default branch, then the runner pushes. A rejected push leaves the local branch ahead, and `prepareRepo` then refuses every later request.

## Goals / Non-Goals

**Goals:** one new module owns clones; everything else keeps working on paths; a clone never needs a person.

**Non-Goals:** rebasing and retrying a rejected release by itself (the change would no longer be what was tested; it belongs to the later work on keeping requests up to date).

## Decisions

**Resolve addresses to paths at the edge.** `clones.ts` turns an address into `<stateDir>/repos/<slug>` and the rest of the runner sees that path. The slug is `<repo name>-<8 hex of sha256(normalized address)>`; a trailing `/` and `.git` are ignored when normalizing. The path depends on the address only, so state files need no change. *Alternative:* carry address objects through every module; more change for no gain.

**"Managed" is a property of the path.** A repo is managed when it is directly under `<stateDir>/repos/`. Tracked requests therefore keep the right behaviour when their address is removed from the config.

**Accepted addresses.** `https://`, `ssh://`, `file://` and `user@host:path`. Others, `ext::` in particular, which runs commands, are rejected. So is a user:password or token in an http(s) address, since it would end up in `.git/config` and logs; git's credential helpers are for that. A leading `-` is rejected, and `--` precedes the address on the command line.

**Clone to a temporary name, then rename.** `git clone` goes to `<slug>.tmp-<pid>` and is renamed when complete. Leftover `.tmp-*` folders of the same slug are removed before cloning. The runner created them itself, and only one runner uses a state folder. A full clone is used, since merge bases need history. Limit: 10 minutes.

**No prompts.** `GIT_TERMINAL_PROMPT=0` as today, plus `GIT_SSH_COMMAND` with `BatchMode=yes` when the variable is not set already.

**One lock per repo.** An in-process async lock keyed by path covers: update, `prepareRepo` + worktree creation, and merge + push. The release tests run outside the lock, since they take minutes. An update in between is welcome: the merge then rebases onto the newest commit, which makes a rejected push less likely.

**Updating.** At most every 60 s per repo, started from `tick()` without being awaited, so a slow remote does not delay polling. It runs `git fetch --prune <remote>`, then, only when the local default branch is strictly behind, `git merge --ff-only`. When it is ahead (a push is pending) or diverged, it stops after the fetch. A failed update is logged once per reason and does not stop the project. `prepareRepo` does the same fast-forward for a managed repo instead of refusing with "update it first". `file://` and `origin` need no special cases: a clone always has the remote `origin`.

**Startup.** `run` clones what is missing before its banner, and prints a line per clone. Failed clones are retried from the same 60 s timer. `login`, `adopt` and `status` never clone; a repo without a clone is reported as "not cloned yet".

**Access check.** `git push --dry-run origin refs/remotes/origin/<default>:refs/heads/<default>`. It contacts the push endpoint, which needs write access, and changes nothing. `git var GIT_COMMITTER_IDENT` and `GIT_AUTHOR_IDENT` check the identity. Both only warn: discussing a request is useful without push access.

**Rejected push.** For a managed repo, inside the lock: save the tip as `refs/nooted/saved/<short id>-<time>` (the scheme `saveWork` uses), fetch, and `git reset --hard <remote>/<default>` in the clone. The reset runs only after the save has succeeded, and only on a managed path. *Alternative:* leave it to a person, as today; in a container nobody can.

**Same project twice.** After resolving, a second repo with an already seen origin + project id is skipped. Entries of the old `projects` list for one repo are unaffected, since their ids differ.

## Risks / Trade-offs

- [`reset --hard` is destructive] → only under `<stateDir>/repos/`, only after the commit is saved; tested against a checkout listed by path, which must stay untouched.
- [The push check cannot see branch protection] → the message promises access, not success; a real rejection is handled as above.
- [After a rejected push the request has no worktree and cannot simply be approved again] → same as today; the comment names the saved commit. Solved properly by the later work on keeping up with the default branch.
- [Clones of removed addresses stay on disk] → documented; deleting could lose saved work.
- [An agent could edit the clone's working tree through an absolute path] → no new exposure; the fast-forward fails on conflicting edits and says so.

## Migration Plan

None needed. To switch a repo from path to address, replace the entry in `repos`; requests already tracked finish in the old checkout. Rolling back is putting the path back.
