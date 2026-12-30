# Design

## Context

See `proposal.md` for why. What shapes the approach:

- Both `add_comment` (`apps/server/src/mcp/tools.ts`) and the runner's `comment` (`apps/runner/src/tools.ts`) define their own zod input. The runner forwards through `NootedClient.addComment`.
- The request page already passes the latest comment to `StatusBox` as `agentSaid` when an agent wrote it, and shows it for the kinds `question` and `review`.
- `useRequestActions` runs one action at a time and stays busy until the page has fresh data.

## Goals / Non-Goals

**Goals:** an answer needs no typing; nothing the agent writes gets any authority by being a button.

**Non-Goals:** a general form or poll format; knowing on the server which answer was chosen; changes to titles or to `requestStatus`.

## Decisions

**Answers are a column on the comment, not part of its text.** Migration `011_comment_answers` adds `answers TEXT` (nullable, a JSON array) to `feedback_comments`. Parsing a list out of the body would be fragile, and a separate table buys nothing because answers are never queried or changed on their own. In code and in the API it is `answers: string[] | null`.

**The server owns the limits.** One zod schema in the server (2 to 4 items, trimmed, 1 to 60 characters, no line breaks, unique) is used by `add_comment`. The runner's tool repeats it so that the agent gets the error directly. The console's comment route keeps its own schema, which drops unknown fields, and the repo refuses answers from a user author, like it does attachments.

**Pressing selects; the existing buttons send (the owner's decision).** The box keeps the selected answer next to the draft and builds one text from both, which Comment, Ctrl+Enter, Start work and "Send but don't start work" use wherever they use the draft today, including the 4000-character check. So Start work sends the answer and starts in one step, a wrong press costs nothing, and the server sees a normal `POST …/comments`. Copying the answer into the text field was considered: it would overwrite or mix with what is already written there. The selection belongs to one comment id, so it is dropped when that comment is no longer the latest. It isn't kept when the page is left, unlike the draft.

**The page decides from the latest comment.** `$itemId.tsx` passes `answers` only when the last comment is an agent's. The box shows them for `question`, `review`, `start` and `idle`. The last two matter for agents connected without the runner, which report no activity; there the agent's text is shown together with the buttons, because buttons without their question make no sense. With answers, the text uses the six-line form also in a review, so the question isn't cut after three lines.

**All answers look the same.** Unselected, they use the outline button, in the agent's order. The filled button stays reserved for the box's main action. The order carries the recommendation, and the agent says in the text what it recommends; a "Recommended" label would be wrong whenever the agent has no preference.

**Toggle buttons with `aria-pressed`** in a named group, not radio buttons, because a selection can be cleared. The selected one gets a check mark and a stronger border.

## Risks / Trade-offs

- [The agent words an answer so that a person seems to approve something] → The comment has no effect on status or approval, and the digest already says that comment text is not authorization. The button shows exactly what is sent, and nothing is sent by selecting.
- [Two people press different answers before their pages refresh] → Both become comments and the agent reads both, as with typed answers today.
- [The agent offers answers to questions that need a real explanation] → The text field is always there; the prompt asks for answers only when a few are likely.

## Migration Plan

The migration only adds a nullable column; older server code ignores it, so going back is safe. An older server drops the unknown `answers` field and posts the comment without buttons, and an older runner never sends it, so either can be updated first. The user restarts their dev server and runner to get the change.
