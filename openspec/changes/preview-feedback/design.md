# Design

## Context

See proposal.md for motivation. Observed in the code:
- The SDK keeps its sign-in token in `sessionStorage` (`nooted:token:<projectKey>` as `{ token, expiresAt, user }`), so a token fits the existing upload path. Upload tokens (`upload_tokens`: hash, user, project, expiry, revoked) are 12 hours, bound to a user and project, and checked by `requireUploadToken`; `sdkOriginCheck` and `sdkPreflight` compare the request's Origin with the project's allowed origins (exact match in `project_origins`).
- The loader (`packages/sdk/src/loader/loader.ts`, minified into `code.generated.ts` by `build:loader`) starts the SDK only when `nooted:enabled` is set in `localStorage`, must stay at most 1 KB gzipped, and is pasted into apps as a snippet whose CSP hash changes whenever its text changes.
- Reports are now comments (`addReportComment(projectId, itemId, reporter, report, deps)`), idempotent by client report id, which leaves an approval in place.

## Goals / Non-Goals

**Goals:**
- Feedback on a preview needs no sign-in and lands as a comment on the request under review.
- A leaked token can do very little, for a short time.

**Non-Goals:**
- Stable preview addresses, feedback for non-members, new runner behaviour.

## Decisions

**A preview token is an upload token with two extra bindings.** Migration 008 adds nullable `item_id`, `audience_origin` and `report_count` to `upload_tokens`. A row with an `item_id` is a preview token. This reuses hashing, expiry, revocation and the bearer plumbing. Preview tokens are only accepted by the three SDK routes that make sense (`POST /api/sdk/reports`, `GET /api/sdk/token`, `DELETE /api/sdk/token`) through an explicit allow flag on `requireUploadToken`; every other route, and the whole console API (cookie sessions only), keeps rejecting them. Alternative: a separate table. Rejected: a second copy of the same machinery.

**Bound to one origin instead of widening the project's list.** The token carries the exact origin of the preview URL at the time it was issued. `sdkOriginCheck` accepts a preview token only from that origin and ignores the project's list for it. A wildcard such as `*.trycloudflare.com` would let anyone host a page on that domain and use the project's public key to phish sign-ins; an origin-bound token cannot be used from anywhere else. A preflight has no token, so `sdkPreflight` additionally answers for any origin that is the audience of a live (unexpired, unrevoked, request still active) preview token: a DB lookup by origin. The real request still enforces the binding.

**Issued only through the console, to the member who clicks.** `POST /api/projects/:id/feedback/:itemId/preview-token` (cookie session, member of the project) requires an https preview URL and a New, In progress or Approved request, strips any fragment from the stored URL, revokes that member's earlier preview tokens for the request, issues a 4-hour token and answers `{ url: "<previewUrl>#nooted=<token>", expiresAt }` with `Cache-Control: no-store`. If the runner's tunnel restarts the origin changes; the person simply opens the preview again and gets a token for the new origin.

**The token travels in the URL fragment.** A fragment is never sent to a server, so it stays out of the tunnel's logs and out of `Referer`. The loader reads it before the app runs (it is the first script in `<head>`), stores it in `sessionStorage['nooted:preview']` (this tab only, so it does not enable Nooted on the device) and removes just the `nooted` parameter with `history.replaceState`, which does not add a history entry. The loader's condition to start the SDK becomes `localStorage enabled OR the sessionStorage key`. The loader stays within 1 KB gzipped; the build test measures it and the code is trimmed if needed. The runtime also reads the fragment itself as a fallback, so an app whose loader has not been re-pasted but which loads the SDK still works.

**The SDK turns the raw token into its normal stored token.** On start, if `nooted:preview` exists, the runtime calls `GET /api/sdk/token` with it (origin-checked); the answer `{ expiresAt, user: { name, email } }` becomes the usual `StoredToken` under `nooted:token:<projectKey>`, so the existing upload path works unchanged. The answer contains nothing about the request. The SDK sets a preview flag that forces the floating button and adds one line to the report window ("This report is added to the request you are reviewing in Nooted"). A 401 or 403 (expired, replaced, ended) clears both keys and shows "This preview link has expired. Open the preview again from Nooted."

**Reports become comments, with a cap.** The ingest path for a token that has an `item_id` runs the same size, gzip and payload validation, then `addReportComment` for that request as the member the token was issued to (label from the member's name), idempotent by `(item_id, client report id)`. `report_count` is incremented in the same transaction and a token over 50 gets 429, so a misbehaving preview page cannot flood a thread. An approved request stays approved. The token check also joins the request's status, so a Done or Dismissed request ends its tokens immediately without a cleanup job.

**Console button.** Next to the preview link, **Open preview and leave feedback** opens a blank tab synchronously in the click (so pop-up blockers allow it), fetches the link, clears the new tab's opener and navigates it; on failure it closes the tab and shows the error. The plain preview link stays.

## Risks / Trade-offs

- [The preview page runs code the agent wrote and can read the token] → The token can only post reports to one request, from one origin, for 4 hours, up to 50 times; it reads nothing. Accepted.
- [The fragment is visible in the address bar for an instant, and the first history entry of the new tab holds it until replaced] → `replaceState` rewrites that entry; the token is short-lived.
- [Apps must paste the new snippet and update a CSP hash] → Documented; the project settings page already generates the current snippet; old snippets keep working except for preview mode, and the runtime's own fragment fallback covers apps that load the SDK another way.
- [The loader grows] → Measured against the 1 KB gzipped budget in its test; trim if needed.
- [Tunnel restarts change the origin] → The token stops matching; the person reopens the preview. Documented.
- [A preflight answered for any live preview origin reveals that an origin is in use] → It is an unauthenticated yes/no about an origin the asker already controls; no request data is returned.

## Migration Plan

Additive: migration 008 adds three nullable or defaulted columns; existing tokens are unaffected. Deploy Nooted first, then re-paste the snippet in the apps that want preview mode. Rolling back the server image is safe; the older server ignores the columns, and preview tokens then simply stop working.
