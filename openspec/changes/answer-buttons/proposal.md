# Proposal

## Why

The agent often ends a turn with a question that has two or three likely answers, and the person has to type one of them, which is slow on a phone. The request page was designed with answer buttons, but they were left out because the agent can only write plain text.

## What Changes

- An agent can send 2 to 4 short suggested answers with a comment, the one it recommends first. Both the server's `add_comment` and the runner's `comment` tool take them as an optional `answers` list.
- The answers are stored with the comment and returned with it. The digest agents read lists them too.
- The status box on the request page shows them as buttons under the agent's question. They belong to the latest comment only, and disappear as soon as anyone replies.
- Pressing one selects it; pressing it again clears it. Nothing is sent until the person presses Comment or Start work, which send the selected answer as an ordinary comment by that person, followed by anything written in the text field. Selecting never starts, approves or finishes anything.
- The runner's rules tell the agent when to offer answers.

Not in this change: buttons on the preview's report bar, choosing several answers, answers from people, and showing old, unused answers in the thread.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `feedback-comments`: an agent comment can carry suggested answers.
- `mcp-server`: `add_comment` takes answers, and the digest lists them.
- `runner-agent-session`: the session's `comment` tool takes answers, and the instructions say when to use them.
- `request-page`: the status box shows the answers as buttons. This capability is introduced by `quiet-ui`, so archive `quiet-ui` before this change.

## Impact

- `apps/server`: migration `011_comment_answers` (one nullable column), comment repo and routes, `add_comment`, digest.
- `apps/runner`: `comment` tool, Nooted client, system prompt, the fake Nooted used in tests.
- `apps/web`: status box and request page.
- `packages/sdk/e2e`: request page tests and their seeds. `README.md`: the tool table.
- No new dependencies or permissions. Server and runner can be updated in either order.
