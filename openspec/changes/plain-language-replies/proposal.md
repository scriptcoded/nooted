# Proposal

## Why

Some people who use Nooted are not technical. Messages in a request's thread name files, commits, branches and test output, so those people can't tell what happened or what is asked of them. Developers read the same thread and still need those facts.

## What Changes

- The agent writes every message for a reader who doesn't program: the reply, title, summary, question and answer options.
- A message from an agent or from the runner can carry `details`: the technical part, in Markdown. The request page shows it closed, under "Technical details".
- A person can choose "Always show technical details". It is kept in their browser.
- The runner's own messages (ready to review, released, not released, needs attention) say what happened and what to do in plain words. Commit hashes, git messages, file names and command output move to `details`.
- Fixed status and activity texts stop using words such as merge, push, manifest and worktree.
- Agents still get `details` when they read a thread.

Not included: two separate modes with two versions of each message, rewriting old messages, translation to other languages, and the runner's command line output.

## Capabilities

### New Capabilities
- `plain-language`: who messages and status texts are written for, where technical facts go, and how a person shows them.

### Modified Capabilities

None. The reply fields this builds on are still in unarchived changes, so the new requirements are added under the new capability.

## Impact

- `apps/server`: a migration (`018`), `add_comment` takes `details`, the comment API and the MCP digest return it.
- `apps/runner`: the system prompt, the `comment` tool, the runner's own comments, the activity texts.
- `apps/web`: the request page's thread, the account menu.
- `packages/shared`: status texts, reply field limits.
- Depends on the `redesign` branch being merged: it changes the same thread, status texts and migrations (`017`).
- Order to go live: server first, then runner. An older server drops `details` without an error.
