# Proposal

## Why

The first build of the request page shows the agent's reply as one text that the box cuts off, so the question a person has to answer is often the part that is hidden. Messages show `**` signs, say "Nooted runner" where the work was done by Claude Code, and nobody can attach a picture to a comment. These are the corrections in note 6 of the design.

## What Changes

- An agent sends the parts of a reply as separate fields: a title for the change, the reply, one question, 2 to 4 options, and one line on what it plans or did. The server checks and stores them.
- The status box shows only the question and its options, or one line about what comes next. It never shows an excerpt. Replies without the fields are announced with "The agent replied".
- The agent's title is the heading and the sidebar row.
- Options are a list with round marks, ending in "Answer in your own words…".
- Messages have a picture or initial, a name, and text under the name. Replies and comments are formatted; raw HTML is not interpreted. Older long messages are cut with "Show all".
- Messages name the agent ("Claude Code"), and each stores its agent and model.
- The sidebar is as high as the window and scrolls by itself.
- The status menu is removed. "Withdraw approval", "Mark as done", "Dismiss" and "Reopen" are in the "…" menu next to the title; a dismissed request also has a Reopen button.
- A + button in the box attaches pictures to a comment, through a new upload route with size and type checks.

Not in this change: other agents than Claude Code, a "Dismissed" group in the sidebar, and search over replies.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `feedback-comments`: reply fields, agent and model, pictures on comments by people.
- `mcp-server`: `add_comment` takes the fields; the digest lists them.
- `runner-agent-session`: the `comment` tool and the instructions.
- `request-page`: the status box, options, messages, sidebar and menu. Introduced by `quiet-ui`; archive that and `answer-buttons` first.

## Impact

- `apps/server`: migration `016_reply_fields`, comment repo and routes, attachment upload route, `add_comment`, digest.
- `apps/runner`: `comment` tool, Nooted client, system prompt, the fake Nooted.
- `apps/web`: request page. New dependency `mdast-util-from-markdown` (a Markdown parser; the page builds the elements itself).
- `packages/shared`: the field limits, the current reply of a thread, the box's wording.
- Update the server before the runner: an older server drops the new fields.
