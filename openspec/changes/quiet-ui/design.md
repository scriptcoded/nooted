## Decisions

**One status module, no framework.** `requestStatus(input)` in `packages/shared` returns `{ kind, icon, title, text, hint, turn, main, other, placeholder, group }`. The console's box, its sidebar and (later) the report bar read the same result, so the wording is written once. It is pure and gets `now` passed in.

**Rounds are derived, not stored.** Round 1 starts at the first change to In progress. A new round starts at the first comment by a person after the agent has answered in the current round, which is when the runner starts one. Deriving it means the runner needs no change. Without a recorded start there are no rounds.

**Status changes are recorded in the same transaction as the change.** `status_events` holds item, from, to, actor kind and label, time, and `no_preview` for an approval. Labels are copied like comment authors, so removing an account keeps the history.

**Two looks side by side.** The new page lives under its own layout route `_quiet`, with the same address as before. Tailwind is loaded without its global reset, which would restyle the Material UI screens; the reset it needs is limited to `.nt`. Tokens are `--nt-*` variables on `:root` and `:host`, so the same file works in the console and in the report bar's shadow DOM.

**Colour scheme follows the system** in both parts, as the console does today.

**The report bar keeps the engine.** Capture, marking, tokens in the note, sign-in, upload queue and preview sign-in stay as they are; only `runtime/ui` changes. The bar's position is a pure module (edge from centre, distance along the edge), so dragging and arrow keys are tested without a browser.

## Risks

- Migration 010 can't be undone by checking out `main` again: the migrator refuses a database with a migration it doesn't know. Try the branch on a copy of the data, or merge it.
- The agent's text is shown as plain text, as today.
