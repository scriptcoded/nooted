# Design

## Context

Written against the `redesign` branch. An agent comment already has `body`, `question`, `options`, `summary`, `agent` and `model` apart from each other (migration 016). The runner's agent posts through the runner's `comment` tool; the runner and other agents post through the server's `add_comment`. The runner also writes comments itself (`orchestrator.ts`, `release.ts`), and the `comment` tool adds a screenshot footer to the reply.

## Goals / Non-Goals

**Goals:** one thread that both kinds of reader can use; no extra agent turns.

**Non-Goals:** hiding technical facts from anyone (`details` is not access control); changing what the agent may do; see proposal.md for the rest.

## Decisions

1. **One message with a details part, not two modes.** A mode needs two versions of every message, or a second model call that costs money and can drift from the original. The per-person setting only opens the sections.
2. **A new nullable column `details` on comments (migration 018).** Alternative: a `<details>` block in the body. Raw HTML isn't rendered, and it would count against the body's limit and could be cut.
3. **Only `add_comment` accepts `details`.** The person's comment API has no such field, so a person's comment can't have them.
4. **Runner messages are a pair `{ body, details }`** built where the text is written. `releaseCause` picks the attention cause by matching the wording of release messages (`activity.ts`), so it is replaced by a `cause` field on the release outcome before any wording changes.
5. **Screenshot footer:** the list goes to `details`; one plain line per warning stays in the body.
6. **The setting is kept in `localStorage`.** Alternative: a user column and endpoint. Not worth it for one switch; it can move later.
7. **Plain wording** (owner may change any of these):

| Now | Becomes |
| --- | --- |
| The preview manifest is missing or invalid | The preview is not set up correctly |
| A required service is not running | Something the preview needs is not running |
| The repository needs updating | The project needs a fix from a developer |
| The worktree is missing | The work on this request was lost |
| The release hit a merge conflict | Another change got in the way |
| The push was rejected | The change could not be published |
| Cost limit reached | This request reached its spending limit |
| Merging and pushing | Publishing the change |
| Checking the release (dry run) | Practising the publish |
| Merged / The change passed the tests and was merged. | Accepted / The change passed the checks and was saved. |
| Merged and live on dev | On the test site |
| Merged, releasing to production | Accepted, going live now |
| Goes to production with the next GitHub release. | Goes live with the next release. |
| The tests run next. The change is merged if they pass. | Checks run next. The change is saved if they pass. |

"Accepted" is used because the change is not yet visible to users.

## Risks / Trade-offs

- A model slips into jargon, especially a cheaper one → try on real requests on both Claude and Go, and tighten the prompt.
- Plain words lose precision for developers → the exact text is always in `details`.
- A developer misses a warning inside closed details → warnings a person must act on stay in the body; developers can turn the setting on.
- Command output in `details` is untrusted text → rendered like any Markdown, raw HTML not interpreted, and fenced in the digest.
- A runner newer than the server loses `details` without an error → deploy the server first.

## Migration Plan

Merge after `redesign`. Deploy the server, then restart the runner. Rolling back leaves an unused column.
