# Tasks

## 1. Server

- [ ] 1.1 Migration `011_comment_answers` (nullable `answers`), registered in `migrate.ts` and `schema.ts`; verify with a test in `migrate.test.ts` that existing comments survive with `answers` null
- [ ] 1.2 `addComment` stores answers for agents and refuses them from users, and `listComments`/`getComment` return them; verify in `repo.test.ts`, including that order is kept
- [ ] 1.3 Comment list and request detail return `answers`; the console's comment route ignores the field; verify in `routes.test.ts`, including that posting "Approve and merge" leaves status and approval unchanged
- [ ] 1.4 `add_comment` takes `answers` with the limits from the spec, and its description and the README tool table mention it; verify in `mcp.test.ts` with valid lists and every invalid case in the spec, checking that nothing is posted
- [ ] 1.5 The digest lists the answers with their comment, unable to break its structure; verify in `digest.test.ts` with an answer containing Markdown and backticks

## 2. Runner

- [ ] 2.1 `comment` tool and `NootedClient.addComment` pass `answers` on, and leave the field out when there are none; the fake Nooted accepts and records it; verify in `tools.test.ts` and `nooted-client.test.ts`, including a rejected list and a comment with both screenshots and answers
- [ ] 2.2 One line in the system prompt's rules on when and how to offer answers; verify with a test that triage, discussion and implementing prompts contain it

## 3. Request page

- [ ] 3.1 `answers` on the page's comment type, passed to `StatusBox` only from an agent's latest comment; the box shows the question and buttons for `question`, `review`, `start` and `idle`; verify in `request-page.spec.ts` for those four, and that they are absent while working, silent, needing attention, and after a reply
- [ ] 3.2 Pressing selects or clears; Comment, Ctrl+Enter, Start work and "Send but don't start work" send the answer with the field's text; the hint under the box says what Start work sends; verify every scenario of "An answer is selected, then sent" in `request-page.spec.ts`
- [ ] 3.3 Group name, selected state, keyboard use, wrapping and sizes; verify in `request-page.spec.ts` and `sizes.spec.ts` with four 60-character answers at 390 px on touch, and look at the pictures from `SHOTS=<dir>` in light and dark

## 4. Together

- [ ] 4.1 Run `pnpm typecheck`, all unit tests and the SDK's browser tests; all pass
- [ ] 4.2 With the user's server and runner restarted by the user, one real request where the agent asks a question with answers and a sent answer gets a reply from the agent

## Workflow follow-up

- Archive `minimize-report-window`, then `quiet-ui`, before this change.
