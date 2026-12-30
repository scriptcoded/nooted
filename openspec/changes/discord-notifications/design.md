# Design

## Context

See `proposal.md` for why. What shapes the approach:

- There is no event bus. What happened is in `status_events`, `feedback_comments` (`author_kind`, `author_user_id`) and `agent_activity`. The last is one mutable row per request; `since` restarts when the runner restarts and clears it, so it cannot identify an event.
- "Waiting" covers both a question and a review. The request page tells them apart by status (`packages/shared/src/request-status.ts`): New is a question, In progress a review. This change uses the same rule, not the runner's detail text.
- Admin is derived from the verified email and `NOOTED_ADMIN_EMAILS`, never stored (`auth/middleware.ts`).
- The server sits on the tailnet, so Discord cannot call it. The browser can, which is all OAuth needs.

## Discord facts

Checked on docs.discord.com on 2026-12-30:

- Authorization code grant with `state` and PKCE. `integration_type=1` with scope `applications.commands` adds the app to the user; the Developer Portal must allow user install. `identify` gives the user's id and name.
- A DM is `POST /users/@me/channels`, then a normal create message. Discord warns that bots opening many DMs quickly may be blocked, and that DMs should generally follow a user action.
- JSON error codes: 50007 cannot send to this user, 50278 the same "due to having no mutual guilds", 10013 unknown user, 40003 opening DMs too fast.
- 429 carries `Retry-After`. Bots have a global limit of 50 requests a second. 10,000 answers of 401, 403 or 429 in 10 minutes get the IP blocked for a while.
- `enforce_nonce` makes a repeat with the same nonce return the first message, for "the past few minutes".
- Revocation events need a public webhook address.

**Not confirmed in official documentation:**

- That a user install alone lets the bot send a DM without a shared server. Developers report that it does; Discord's pages do not say.
- That one authorization request with `response_type=code`, `identify applications.commands` and `integration_type=1` both returns a code and installs the app.
- What Discord's redirect looks like when the person cancels.
- Whether revoking the token would also remove the user install.
- Which of 50007 and 50278 is returned after a person removes the app.

Task 1.1 settles these with a real application before anything is built on them.

## Decisions

**User install first, shared server as fallback.** Connecting asks for `identify applications.commands` with `integration_type=1`. The test message then shows at once whether DMs arrive, whatever Discord's rules turn out to be. If they don't, the remedy is a server shared with the bot; `DISCORD_INVITE_URL` (optional) puts its invite link on the page. Requiring the `bot` scope or a server for everyone was rejected as more setup than two people need.

**Settings.** `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`: all or none. `DISCORD_INVITE_URL`: optional. `config.discord` is `undefined` when off. The redirect address `${PUBLIC_URL}/auth/discord/callback` is registered in the Developer Portal.

**No user tokens kept.** After reading `/users/@me` they are dropped. They are not revoked either, until task 1.1 shows that revoking leaves the install alone.

**No library.** A few `fetch` calls behind a `DiscordClient` interface passed in like `oidc`, so tests use a fake. No gateway connection.

**Two tables** (migration: the next free number). `discord_links`: user id (key), Discord user id (unique), name, DM channel id, enabled, `since`, problem, created. `discord_messages`: id, user id, item id (nullable, cascades), kind, key, event time, due time, attempts, batch id, claimed time, finished time, outcome; unique on (user, kind, key).

**A timer reads stored state; no hooks in the write paths.** Every 15 seconds, only when configured, the server looks at unfinished requests with fresh `waiting` or `needs_attention` activity and inserts a row per recipient, ignoring conflicts. Then it sends due rows. Hooks would need one in each of activity, preview status, comments and status, and could lose an event between the write and the hook.

Let *last person action* be the latest comment by a person (the original report included) or status event with `actor_kind = 'user'`.

| Kind | Stored state that triggers it | Key |
|---|---|---|
| question | status `new`, activity `waiting`, an agent comment after the last person action | item + time of that action |
| ready | status `in_progress`, activity `waiting`, same comment rule, preview not `connecting` or `unreachable` | item + time of that action |
| attention | status not `done`/`dismissed`, activity `needs_attention`, same comment rule | item + time of that action |
| live_dev | `deployments.dev_live_at` set, with `production_live_at` empty or later | item + merge commit |
| limit | agent work held by a usage limit, as `usage-limits` stores it | the limit and when it resets |

The event time is the latest agent comment (for the last two, the record's own time) and must be after the link's `since`. The key makes runner restarts and repeated comments in one turn harmless; a new round, including a new approval after `keep-up-with-main`, always follows a person action.

`deployment-status` offers its first-time report as a hook; the timer reads the stored times instead, which is the same moment and survives a crash. The limit row names no request, and its link goes to the console. `usage-limits` stores a hold on `agent_activity` (state `held`, `hold_reason`, `hold_until`), so the timer reads it there; the reason `paused` from `pause-and-models` sends nothing.

**Nobody hears about their own action** because messages report what the agent or system did, and the recheck drops a message once anyone has acted. The 5 minutes after a recipient's own comment covers someone who is on the page talking to the agent. Detecting an open page was rejected: more moving parts, same effect.

**A failed recheck deletes the row**, so a condition that was only briefly false (the gap between Start work and the runner's report) does not use up the key.

**At most once.** A batch gets an id and a claimed time before the call, and the id is the nonce. A refusal (429, 5xx) clears the claim, so it can be retried after a restart too. No answer at all is retried once with the same nonce, then given up. At start, rows claimed and unfinished are closed as `interrupted`. A missing message costs less than a repeated one, and the page still shows the state.

**Failures.** 50007, 50278, 10013: set the link's problem, delete its waiting rows. 401: stop all sending for 15 minutes and log once; show "cannot send right now". 40003 and 429: wait. Only the status, Discord code and Nooted user id are logged.

**The page is `/settings/notifications`** for every user, beside Connected agents, because project Settings are becoming admin only. API: `GET /api/notifications` (`available`, connection, problem, invite link), `PATCH` (`enabled`), `POST …/test`, `DELETE`. Connect and callback are under `/auth/discord`, require a session, and keep state, verifier and user id in a short-lived httpOnly cookie.

**Message text**, for example:

```
Ready to try: Make the cards bigger (Bung)
<https://nooted.example/projects/…/feedback/…>

Turn these off: <https://nooted.example/settings/notifications>
```

The title is `requestTitle` cut to 80 characters, with addresses removed and Markdown escaped. Sent with `allowed_mentions: {parse: []}` and `SUPPRESS_EMBEDS`.

**Defaults for the owner to confirm:** messages are on after connecting, with one switch for all kinds; the title and project name are in the message; 1 and 5 minute waits; admins get attention and limit messages for every project.

## Risks / Trade-offs

- [User install does not allow DMs] → The test message shows it at once and the page points to the shared server.
- [The title holds something private] → Only the first sentence, cut; people can turn messages off. Without it the message can't be told apart from others.
- [An agent connected without the runner reports no activity] → No messages for its work. Messaging on every agent comment would be far noisier.
- [A person removes the app but shares a server with the bot] → Messages continue; Nooted can't know. Disconnect or the switch stops them.
- [Links open only on the tailnet] → Same as the console today.

## Migration Plan

The migration only adds tables. Without the settings nothing else happens, and older code ignores the tables. To turn it on: create the Discord application (user install, redirect address, bot token), set the variables, and have the user restart the server.

Archive order: none of its specs modify others. `deployment-status` and `usage-limits` come before task groups 4 and 5.
