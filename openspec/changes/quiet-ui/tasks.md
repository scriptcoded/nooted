## 1. Foundation (branch ui-1-foundation)

- [x] 1.1 `packages/shared/src/tokens.css`: `--nt-*` colours for light and dark and the corner sizes, on `:root` and `:host`
- [x] 1.2 `request-status.ts` with tests for every state in the design plus stale, approved, releasing, dismissed and both release models
- [x] 1.3 `rounds.ts` with tests: no start, several rounds, comments while working, withdrawn approval
- [x] 1.4 `icons.ts`: one set of icons as plain path data, for React and Preact

## 2. Request page (branch ui-2-request-page)

- [x] 2.1 Migration `010_status_events`, recording in every path that changes the status, `history` in the request detail, with tests
- [x] 2.2 Tailwind without its global reset, Base UI, Inter; the existing screens look the same
- [x] 2.3 Layout `_quiet` with sidebar: groups, search, project switcher, user menu, phone drawer
- [x] 2.4 Status box: question, start, working, review, attention, approved, done, dismissed
- [x] 2.5 Rounds, captures and the large view; remove the Material UI parts nothing uses any more
- [x] 2.6 Update the console browser tests, add tests for the new behaviour, check in light, dark and on a phone

## 3. Report bar (branch ui-3-report-bar)

- [x] 3.1 Bar position module with tests: nearest edge, along the edge, corners, arrow keys, phones, remembered place
- [x] 3.2 Bar, drawer, tab and their looks from the shared tokens, light and dark
- [x] 3.3 Sending, sign-in, failed, saved and preview states in bar and drawer
- [x] 3.4 Screenshot and Record modes in the bar; elapsed time only
- [x] 3.5 Draft and captures survive a reload
- [x] 3.6 Update the report window's browser tests, add tests for dragging, keys, hiding and drafts

## 4. Compact sizes (`ui-4-compact`)

- [x] 4.1 Sizes in the shared tokens, by pointer; the request page and sidebar use them
- [x] 4.2 The Material UI screens use the same sizes through the theme
- [x] 4.3 The bar's own sizes; docking reads them from its styles
- [x] 4.4 `e2e/sizes.spec.ts` measures both with a mouse and with touch
