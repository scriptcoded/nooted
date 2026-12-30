# Tasks

Start after `redesign` is merged into `main`; check then that 018 is still the next free migration.

## 1. Store and return details

- [ ] 1.1 Add `details` to the reply limits (8000) and migration `018` with the schema type; verify the migration tests pass
- [ ] 1.2 `add_comment` takes `details` (with the plain-language rule in its description), and the comment API returns it; verify with MCP and route tests, including the over-limit case and that a person's comment can't set it
- [ ] 1.3 The MCP digest includes `details` fenced as data; verify with a digest test

## 2. Request page

- [ ] 2.1 Closed "Technical details" control under a comment, with picture references; verify in a browser test with pointer and keyboard, at desktop and phone widths
- [ ] 2.2 "Always show technical details" in the account menu, kept in the browser; verify in a browser test that it survives a reload

## 3. Agent and runner messages

- [ ] 3.1 The runner's `comment` tool takes `details` and passes it on; move the screenshot list there, keeping a plain warning line in the body; verify with tool tests
- [ ] 3.2 Add the writing and question rules to the system prompt; verify with prompt tests
- [ ] 3.3 Give release outcomes a `cause` and remove the matching on message wording; verify the activity and release tests
- [ ] 3.4 Rewrite the runner's own comments as plain body plus `details`; verify with orchestrator and release tests

## 4. Status texts

- [ ] 4.1 Apply the wording table in design.md to status, activity and attention texts and update the README where it quotes them; verify `pnpm typecheck`, `pnpm -r test` and the browser tests

## 5. Real use

- [ ] 5.1 Ask the owner, then run one real request on Claude and one on Go; verify the messages read plainly and the technical facts are in the details
