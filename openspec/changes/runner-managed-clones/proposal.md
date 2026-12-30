# Proposal

## Why

The runner only watches git checkouts that a person has already cloned, and it merges into that checkout's local default branch. So a person has to clone by hand, must not use the clone for their own work, and has to update it when someone else pushes. That gets in the way on a workstation, and it cannot work in a container, which is where the runner is going next.

## What Changes

- An entry in `repos` may be a **git address** (`https://…`, `ssh://…`, `git@host:path`) as well as an absolute path. Existing configs keep working unchanged.
- For an address, the runner **clones the repo into its own data folder** on start and uses that clone. It never touches a person's checkout of the same repo.
- The runner **keeps the clone up to date** by itself, so a push by someone else no longer blocks new requests, and a newly pushed `.nooted/` folder is noticed without a restart.
- At startup it **checks that it can push and commit**, and says so then rather than after someone has pressed Approve.
- A clone that fails (no access, no network) stops only that project and is retried.
- After a **rejected push**, the runner keeps the merged commit under a hidden reference and puts its clone back in step with the remote, so one rejected release does not block every later request.
- `init` refuses a repo given by address and says to run it on a checkout of your own, since its files are for a person to review and commit.

## Capabilities

### New Capabilities
- `runner-managed-clones`: repos given by address: how they are cloned, kept up to date, checked and recovered.

### Modified Capabilities
- `runner-setup`: `repos` accepts git addresses.
- `runner-release`: what happens to a clone of the runner's own when a push is rejected.

## Impact

- **Code** (`apps/runner`): new `clones.ts`; changes in `config.ts`, `projects.ts`, `worktree.ts`, `release.ts`, `orchestrator.ts`, `runtime.ts` and `cli.ts`.
- **Disk**: clones and their worktrees live under `<stateDir>/repos/`.
- **Docs**: README, "Agent runner".
- **No server change**, no new dependency and no change to the state file's format.
- **Order of archiving**: `repo-local-runner-config` changes the same `runner-setup` requirement and is not archived yet. It must be archived before this change.
- **Out of scope**: choosing repos from Nooted's console, the container image, git credentials handling (git's own setup is used), shallow clones and submodules, bringing the default branch into a request that is under way, deleting clones that are no longer listed.
