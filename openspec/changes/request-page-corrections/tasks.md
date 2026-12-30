# Tasks

## 1. Server

- [x] 1.1 Migration `015_reply_fields`; verify in `migrate.test.ts` that old comments survive
- [x] 1.2 Field limits in `@nooted/shared/agent-reply`; `addComment` stores the fields for agents only and the title on the request; old `answers` read as options; verify in `agent-reply.test.ts` and `repo.test.ts`
- [x] 1.3 `add_comment` takes and checks the fields; the digest lists question and options; comment, detail and list routes return them; README tool table; verify in `mcp.test.ts`, `digest.test.ts` and `routes.test.ts`

## 2. Runner

- [x] 2.1 `comment` tool and `NootedClient.addComment` pass the fields, agent and model on; verify in `tools.test.ts` and `nooted-client.test.ts`
- [x] 2.2 The system prompt says what goes in which field; verify in `prompt.test.ts`

## 3. Request page

- [x] 3.1 `currentReply` and the box's wording: question, plan line, "The agent replied"; verify in `agent-reply.test.ts`, `request-status.test.ts` and `request-page.spec.ts`
- [x] 3.2 The agent's title in heading and sidebar; verify in `request-page.spec.ts`
- [x] 3.3 Options as radio buttons with "Answer in your own words…"; verify in `request-page.spec.ts` and `sizes.spec.ts`
- [x] 3.4 Messages with picture or initial, agent names, "Show all"; verify in `request-page.spec.ts`
- [x] 3.5 Formatted text; verify with hostile input in `markdown.test.ts` and `request-page.spec.ts`
- [x] 3.6 Sidebar at window height with its own scrolling; verify in `request-page.spec.ts`
- [x] 3.7 Status menu replaced by the "…" menu and Reopen; verify in `request-page.spec.ts` and `mcp.spec.ts`

## 4. Pictures on comments

- [ ] 4.1 Upload route and `attachmentIds` on a person's comment, with size, type and ownership checks; verify in `routes.test.ts` and `repo.test.ts`
- [ ] 4.2 The + button in the box wherever one can write, with previews and removal; verify in `request-page.spec.ts`

## 5. Together

- [ ] 5.1 `pnpm typecheck`, all unit tests and all browser tests pass
- [ ] 5.2 Pictures of the two "A long reply" frames next to the built page, desktop and phone, light and dark
- [ ] 5.3 With the user's server and runner restarted by the user, one real request where the agent sends title, question and options and gets an answer
