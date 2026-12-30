# Tasks

## 1. Connecting (server)

- [ ] 1.1 With the user's Discord application and two accounts, check the unconfirmed points in design.md (user install alone, the combined authorization request, cancel, revocation, error codes) with a throwaway script outside the repo; verify by recording each answer in design.md, and changing the design first if the connect flow doesn't hold
- [ ] 1.2 The four settings in `config.ts`, `.env.example` and README with setup steps; verify in `config.test.ts` for none, all and partial
- [ ] 1.3 Migration (next free number) for `discord_links` and `discord_messages`, registered in `migrate.ts` and `schema.ts`; verify in `migrate.test.ts` that both delete with their user or item
- [ ] 1.4 `DiscordClient` (authorize URL, code exchange, open DM, send with nonce, mentions and embeds off) with typed failures (unreachable, rate limited, bad token, temporary) and a fake for tests; verify with tests against a stubbed `fetch`, checking no secret appears in errors
- [ ] 1.5 `/auth/discord` connect and callback and `/api/notifications` (get, switch, test, disconnect); verify with route tests for every `discord-connection` scenario on the server, including 404s when not configured and that no Discord token is stored

## 2. Notifications page (console)

- [ ] 2.1 `/settings/notifications`: connect, Discord name, switch, test, disconnect, problem text with invite link; verify in a browser test with a faked server for each state, at 390 px, keyboard use included, and look at the pictures in light and dark
- [ ] 2.2 Menu item in `_authed.tsx` and the sidebar's account menu, hidden when not configured, worded and marked with an icon when not working; verify in the same browser test

## 3. Sending: question, ready, attention

- [ ] 3.1 Finding: recipients, the three triggers and keys, `since`, membership; verify with tests over a real database and a fake clock for every scenario in those requirements, "Who is sent to" and runner and server restarts
- [ ] 3.2 Waiting, recheck, grouping and message text; verify with fake-clock tests for every scenario in "Wait and recheck", "Grouped" and "Message content"
- [ ] 3.3 Sending, claims, retries, unreachable and bad token, started in `index.ts` only when configured and stopped on shutdown; verify with the fake client for every scenario in "At most once" and "Retries", and in `shutdown.test.ts` that shutdown waits for a send

## 4. Live on dev (after `deployment-status`)

- [ ] 4.1 `live_dev` finding and text; verify with tests for both scenarios, a second merge after reopening, repeated checks and a restart

## 5. Paused by a limit (after `usage-limits`)

- [ ] 5.1 `limit` finding and text; verify with tests that a limit pause sends once to each admin and a button pause sends nothing

## 6. Together

- [ ] 6.1 Run `pnpm typecheck`, all unit tests and browser tests, with and without Discord settings; all pass
- [ ] 6.2 With the server and runner restarted by the user, one real request: connect, get the test message, a question and a ready message, then turn messages off and get none
