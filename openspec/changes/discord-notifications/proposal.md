# Proposal

## Why

Nooted only says that something waits for a person while its page is open. A question from the agent or a change ready to try can sit for hours, and two people sharing one runner lose that time.

## What Changes

- A person connects their Discord account with a "Connect Discord" button, can turn messages off, send a test message and disconnect.
- A Discord bot sends them a direct message:

| Message | Who gets it |
|---|---|
| The agent has a question | The requester |
| Ready to try | The requester and people who commented |
| Live on dev | The requester |
| Needs attention | Admins |
| Paused by a limit | Admins |

- Each event is sent at most once, also across restarts. Messages wait a short while, are dropped when no longer true, and are grouped per person.
- A message holds the request's short title, the project's name and a link. No comment text, preview link or names.
- Discord is optional. Without its settings, Nooted looks and behaves as before.

Not in this change: channel or webhook messages, replying or acting from Discord, choosing kinds of message one by one, email or push, per-project settings, and learning from Discord that a person removed the app.

## Capabilities

### New Capabilities

- `discord-connection`: connecting, turning off, testing and disconnecting a Discord account, and the server's Discord settings.
- `discord-notifications`: which messages are sent, to whom, when, and what they contain.

### Modified Capabilities

None.

## Impact

- `apps/server`: a migration (the next free number) with two tables, three optional settings, a small Discord client, `/auth/discord/*` and `/api/notifications` routes, and a timer that finds and sends messages.
- `apps/web`: a Notifications page and one item in both account menus.
- `README.md`, `.env.example`: how to set up the Discord application.
- No new dependencies. The runner is not changed.
- "Live on dev" needs `deployment-status`, "paused by a limit" needs `usage-limits`. Each is its own task group and can follow later.
