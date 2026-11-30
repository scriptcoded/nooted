# Tasks

## 1. Data model and shared types

- [x] 1.1 Add `approved` to `packages/shared/src/status.ts` with label, plus an `AGENT_STATUSES` export without it; verify `pnpm typecheck` passes
- [x] 1.2 Add migration `005_collaboration` (tables `feedback_comments`, `comment_attachments`; columns `updated_at`, `preview_url`, `approved_by`, `approved_at` on `feedback_items`, `updated_at` backfilled) and update `db/schema.ts`; verify extended `migrate.test.ts` passes on a fresh DB and on a DB at 004
- [x] 1.3 Extend `feedback/repo.ts` with `approve`, comment and attachment methods, `setPreviewUrl`, `listChanges`; every mutation bumps `updated_at`, and agent mutations withdraw approval in the same transaction; verify repo unit tests cover approve, withdraw-on-agent-activity, no withdraw on human comment, change-feed ordering and paging with equal timestamps
- [x] 1.4 Reject plain status changes to `approved` in `repo.setStatus`; clear approval fields when leaving `approved`; verify tests

## 2. OAuth scope

- [x] 2.1 Add `feedback.collaborate` to accepted scopes, add `DEFAULT_SCOPES`, make the authorize default use it; verify tests: no-scope request yields read+write only, explicit request yields collaborate, discovery lists three scopes
- [x] 2.2 Update consent page and Connected agents page copy for the new scope; verify the web typechecks and the copy states approval is not included

## 3. Console API

- [x] 3.1 Add session-only routes for listing and posting comments, with body validation (1-4000 chars) and 404 for non-members; verify route tests incl. non-member and token-on-console 401
- [x] 3.2 Add attachment GET route (members only, sniffed content type, `nosniff`, private cache) and include comments, attachments, preview URL and approval in the item detail response; verify tests
- [x] 3.3 Add `POST .../approve`; make PATCH reject `approved`; verify tests: member approves, non-member 404, MCP token 401, PATCH approved rejected, withdrawal via PATCH clears the record

## 4. MCP tools

- [x] 4.1 Add `upload_attachment` (magic-byte sniffing, 2 MB, grant-bound, item-bound, scope-gated) and `add_comment` (max 4 attachments, validates ownership, scope-gated); verify mcp tests: scope refusal, bad bytes, oversize, foreign attachment, other-project not-found
- [x] 4.2 Add `set_preview_url` and `list_changes`; restrict `set_feedback_status` to `AGENT_STATUSES`; verify tests incl. https-only, paging, approved refused, and tool inventory containing no approve/release tool
- [x] 4.3 Extend `get_feedback`/`mcp/digest.ts` with preview, approval, thread (last 50, omitted count) and images of the latest comment with images (max 4); verify digest tests incl. thread framing as discussion

## 5. Cleanup and deletion

- [x] 5.1 Remove unreferenced attachments older than 24 h in the existing cleanup timer, and delete comments, attachment rows and blobs (prefix delete) when an item is removed, incl. retention; verify tests with injected clock

## 6. Web

- [x] 6.1 Thread component with composer, agent/user styling, plain-text bodies with inline `[imgN]` images; verify typecheck and rendering in the item page
- [x] 6.2 Approve button, preview link (host shown, noopener/noreferrer), `approved` chip, status select without `approved`; verify typecheck and a manual walk-through in the console

## 7. Docs and integration

- [x] 7.1 Document the scope, tools and the approval/no-release guarantee in the README and docs; verify the documented tool names match `tools/list`
- [x] 7.2 End-to-end check via MCP test client: upload, comment with image, set preview, human approves, agent comment withdraws approval; verify the whole server test suite and `pnpm typecheck` pass
