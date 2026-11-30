# Tasks

## 1. Server: tokens and ingest

- [x] 1.1 Add migration `008_preview_tokens` (nullable `item_id`, `audience_origin`, defaulted `report_count` on `upload_tokens`, an index on `audience_origin`) and the token layer: issuing a preview token (4 hours, revoking the member's earlier ones for the request), verification that also checks the request's status and expiry, and an allow flag so preview tokens work only on `POST /api/sdk/reports`, `GET /api/sdk/token` and `DELETE /api/sdk/token`; verify tests: scope (rejected everywhere else, incl. the console API), expiry, replacement, Done or Dismissed ends it
- [x] 1.2 Origin rules in `sdk/cors.ts`: a preview token is accepted only from its audience origin (ignoring the project's list), the preflight and the 401 CORS header also answer for the audience of a live preview token, `DELETE /token` follows the same rule; verify tests: right origin, wrong origin 403, preflight for a live token's origin, none after revocation or expiry, project-list behaviour unchanged for ordinary tokens
- [x] 1.3 Add `GET /api/sdk/token` (preview tokens only, from the audience origin; returns expiry and the member's name and email and nothing about the request) and make ingest add a report comment for a token tied to a request (same validation and size limits, idempotent by client report id, approval kept, `report_count` incremented in the same transaction, 429 over 50, response with the request id and comment id); verify tests per scenario, incl. no new request created and a retry creating no second comment

## 2. Server: console endpoint

- [x] 2.1 Add `POST /api/projects/:id/feedback/:itemId/preview-token` (session of a project member; https preview URL; New, In progress or Approved; strips a fragment from the stored URL; answers the link and expiry with no-store; 404 for non-members and unknown requests, 401 for an access token); verify route tests incl. no preview, http preview, finished request, non-member, access token and that the link round-trips through `GET /api/sdk/token`

## 3. SDK: loader

- [x] 3.1 Teach the loader the `nooted=<token>` fragment (move it to this tab's `sessionStorage`, remove only that parameter with `replaceState`, load the SDK; also load when a preview token is already held in this tab; never set `nooted:enabled`), keep it at most 1 KB gzipped, regenerate `code.generated.ts`, and update the snippet and CSP-hash tests; verify loader tests: preview link, other fragment content kept, disabled device still makes no request, size budget, hash matches the new snippet

## 4. SDK: runtime

- [x] 4.1 Add preview mode to the runtime: read the held token (and the fragment as a fallback), call `GET /api/sdk/token` and store the result as the usual token, set a preview flag that forces the floating button (even with `button: false`), add the report-window line, and on 401 or 403 clear the token and show the expired-link message; verify tests: tab-only (no `nooted:enabled`), no sign-in asked, forced button, expiry message, ordinary sign-in flow unchanged

## 5. Web

- [x] 5.1 Add **Open preview and leave feedback** to the request page (shown for an https preview URL and a New, In progress or Approved request; opens a blank tab in the click, fetches the link, clears the opener, navigates; closes the tab and shows the error on failure; the plain preview link stays); verify typecheck, the web build and a manual check

## 6. Docs and end-to-end

- [x] 6.1 Document preview feedback in the README (what it is, the button, the 4-hour token, tab-only, that apps re-paste the loader snippet and update a CSP hash, that a tunnel restart needs reopening, the security properties) and refresh the SDK loader section; verify names and numbers against the code
- [x] 6.2 End-to-end check through real entry points: a member requests a link for a request with a preview URL, the SDK's token-details call and a report upload (with an Origin header) succeed from the preview origin and create a report comment on that request, fail from another origin, fail after the request is dismissed and after replacement, the preflight behaves, and a loader test proves the fragment is consumed; verify `pnpm typecheck` and `pnpm -r test` pass

## Workflow follow-up

- Re-paste the loader snippet in the app, open a real preview with the button, point at something and check the comment on the request.
- Archive the change after that check.
