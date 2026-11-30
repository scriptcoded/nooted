# Proposal

## Why

The runner gives each request a live preview, and the person reviewing it wants to point at things on that page and say what to change, which is exactly what Nooted does on a normal page. Today that cannot work on a preview: its address is random for every preview, so Nooted refuses to let it sign in or send reports, and a report would arrive as a brand new request instead of as feedback on the one being reviewed. With reports now being comments (see `report-comments`), feedback from a preview can simply be another comment on its request.

## What Changes

- A signed-in member can press **Open preview and leave feedback** on a request. Nooted issues a **preview token** and opens the preview at `<preview URL>#nooted=<token>`. The token is bound to that member, that request and the preview's own origin, and lives **4 hours**.
- The **loader** (the inline snippet) recognises the `nooted=<token>` fragment: it keeps the token for that tab only, removes it from the address bar and loads the SDK, which then uses the token instead of signing in, shows the Nooted button always, and says in the report window that the report goes to the request under review. The snippet changes, so apps paste the new one (and update its CSP hash).
- A report sent with a preview token becomes a **report comment on that request**, authored by the member, with its own captures; it does not create a request, and it leaves an approval alone. At most 50 per token.
- Origin checks accept the **one origin the token was issued for**, so the project's allowed-origins list is not touched and no wildcard is added.
- Tokens stop working when the request is **Done or Dismissed**, at expiry, or when replaced by a newer one for the same member and request.

## Capabilities

### New Capabilities
- `preview-feedback`: the preview token, how it is issued and ends, reports from a preview as comments, the SDK's preview mode and the console button.

### Modified Capabilities
- `sdk-loader`: the inline loader handles the `nooted=<token>` fragment and a tab-only token.
- `report-ingestion`: a preview token's report becomes a comment on its request; the origin rules accept the token's own origin.
- `feedback-comments`: a report comment may also come from a preview token.
- `sdk-triggers`: the floating button is shown in a preview whatever the app passed.

## Impact

- **Server** (`apps/server`): migration `008_preview_tokens` (columns on `upload_tokens`), token issue and verification, the console endpoint that issues a link, the SDK token-details endpoint, CORS and origin checks, ingest for a token tied to a request, per-token cap.
- **SDK** (`packages/sdk`): loader (still at most 1 KB gzipped) and its generated code and CSP hash, runtime preview mode.
- **Web** (`apps/web`): the **Open preview and leave feedback** button. The project's settings page already shows the generated snippet, so it shows the new one.
- **Apps that embed the SDK**: re-paste the loader snippet to get preview mode (the old snippet keeps working for everything else) and update the CSP hash if they use one.
- **Out of scope**: stable preview addresses, attaching a report to a different request, special runner handling (a report comment already starts a review round like any comment), feedback from people who are not Nooted members.
