# Design

## Context

See `proposal.md`. The box used to show the latest comment's text, clamped. The runner posts its own closing comment after the agent's, and its OAuth client is called "Nooted runner", which is what was stored as the author.

## Decisions

**The fields are columns.** Migration `015_reply_fields` adds `feedback_items.title` and `feedback_comments.question`, `options` (JSON), `summary`, `agent` and `model`, all nullable. `body` stays the reply. The title belongs to the request; the latest one wins.

**One definition of the limits** in `@nooted/shared/agent-reply`, used by the server's `add_comment` and the runner's `comment`: title 80, question 300, summary 160, option label 60 and note 140 characters, all one line; 2 to 4 options with different labels, at most one recommended, and only with a question. The runner's tool calls the reply `reply`; `add_comment` keeps `body`.

**`summary` is added to the plan's fields.** The box has one line on what the agent plans, and it must not be cut out of the reply, so the agent writes it.

**`answers` stays accepted** by `add_comment` from older runners and other agents, and is stored as options without notes. Comments from before the migration are read the same way.

**The box reads the current reply, not the latest comment.** `currentReply` (`@nooted/shared/agent-reply`) takes the agent's comments since a person last wrote or changed the status, and uses the newest question (with its options) and the newest summary among them. So the runner's closing comment doesn't hide the agent's question, and an answered or overtaken question disappears. While the box shows a question, the thread leaves it out of that message; otherwise the message ends with it.

**Options are radio buttons** in a `radiogroup`, the last one "Answer in your own words…", which opens the field. Choosing sends nothing. A choice can be changed but not cleared (the owner's decision).

**Agent names.** The runner sends `agent: "Claude Code"` and the turn's model with each comment. A message shows `agent`, or else its author label, where the label "Nooted runner" reads as "Claude Code" (also in status events). The runner's own notices go the same way.

**Formatted text is built from a syntax tree, never from HTML.** `mdast-util-from-markdown` parses; our renderer (`apps/web/src/quiet/markdown.ts`) makes React elements for a fixed list of node types. HTML nodes come out as the text they are, images as their alt text and address (nothing is loaded), and links only when the address is `http:`, `https:` or `mailto:`. Nesting deeper than 12 is shown as plain text. A single line break stays a line break. No `dangerouslySetInnerHTML` anywhere.

**Pictures from people** use the existing `comment_attachments` table, with `user:<id>` as the grant. `POST …/feedback/:itemId/attachments` takes the raw bytes, requires an `image/*` content type (so another site can't send it without a preflight, which fails), refuses more than 2 MB before buffering, and stores the type found in the bytes. A comment can take up to 4 of the caller's own unused uploads. Unused ones are removed by the existing cleanup. An agent's connection can't link a person's upload, nor the reverse.

**Dismiss and reopen** use the existing status route. Reopen returns to the status the request had when it was dismissed (an approval is not restored: In progress), and a Done request to In progress.

## Risks / Trade-offs

- [An agent words a question or option to look like an approval] → The fields have no effect on status; approval is its own button.
- [A client claims a false agent name] → The message still has the agent's square mark and the word "agent"; client names were already chosen by the client.
- [Markdown changes how a person's note reads] → Only punctuation used as formatting changes; anything HTML stays visible as text.

## Migration Plan

The migration only adds nullable columns. Update the server first, then restart the runner.
