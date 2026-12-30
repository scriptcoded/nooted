## Purpose

Lets a person connect their Discord account to Nooted so the Nooted bot can send them direct messages, and lets them stop it.

## ADDED Requirements

### Requirement: Discord is optional
The server SHALL offer Discord only when the application's client id, client secret and bot token are all configured. With none, Nooted SHALL behave as without this capability: no menu item, no routes that connect, no messages. With only some, it SHALL refuse to start and name the missing ones. The secret and token SHALL never appear in a response, a page or a log.

#### Scenario: Not configured
- **WHEN** the server runs without Discord settings
- **THEN** the account menu has no Notifications item, the connect address returns 404 and nothing is sent to Discord

#### Scenario: Partly configured
- **WHEN** only the client id is set
- **THEN** startup fails and names the two missing settings

### Requirement: Connect an account
A signed-in person SHALL be able to connect through Discord's authorization page, asking only for their Discord identity and to add the app to their account. The callback SHALL be accepted only for the person and browser that started it. Nooted SHALL keep the Discord user id and name, and no Discord access or refresh token. A Discord account SHALL be connected to at most one Nooted user.

#### Scenario: Connected
- **WHEN** a person approves on Discord's page
- **THEN** the Notifications page shows their Discord name and that messages are on

#### Scenario: Cancelled
- **WHEN** a person declines on Discord's page
- **THEN** they return to the Notifications page, which says nothing was connected

#### Scenario: Forged callback
- **WHEN** the callback's state does not match the one issued to this signed-in browser
- **THEN** it is rejected and nothing is connected

#### Scenario: Account already used
- **WHEN** the Discord account is connected to another Nooted user
- **THEN** the connection is refused and the page says why

### Requirement: Test message
Connecting SHALL send a short test message, and the person SHALL be able to send one again from the Notifications page. The page SHALL say whether Discord accepted it.

#### Scenario: Delivered
- **WHEN** a person connects and Discord accepts the message
- **THEN** the page says a test message was sent

#### Scenario: Refused after connecting
- **WHEN** Discord refuses the test message
- **THEN** the account stays connected and the page shows the problem with its remedy

### Requirement: Say when messages cannot arrive
When Discord refuses a message to a person as unreachable, Nooted SHALL stop sending to them until a test message succeeds. The Notifications page and the account menu item SHALL say so in text with an icon. The page SHALL explain what to check: direct messages allowed, the app still added, a server shared with the bot, with the invite link when one is configured.

#### Scenario: Closed direct messages
- **WHEN** Discord answers that it cannot send messages to the person
- **THEN** the menu item reads that notifications are not working, and no further messages are tried

#### Scenario: Fixed
- **WHEN** the person opens direct messages and sends a test message that is accepted
- **THEN** the problem is cleared and messages resume with events from then on

#### Scenario: Bot token rejected
- **WHEN** Discord rejects the bot token
- **THEN** the page says Nooted cannot send messages right now, and no person's connection is marked as broken

### Requirement: Turn off and disconnect
A connected person SHALL be able to turn messages off and on again, and to disconnect. Messages still waiting SHALL be dropped. Events from while messages were off SHALL NOT be sent later. Disconnecting SHALL delete the stored Discord user id and name.

#### Scenario: Off
- **WHEN** a person turns messages off while one is waiting
- **THEN** it is not sent, and the account stays connected

#### Scenario: On again
- **WHEN** they turn messages on a day later
- **THEN** nothing from that day is sent

#### Scenario: Disconnected
- **WHEN** a person disconnects
- **THEN** the page offers Connect Discord again and no message reaches them
