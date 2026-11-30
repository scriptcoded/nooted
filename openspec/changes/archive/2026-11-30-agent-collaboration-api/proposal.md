# Proposal

## Why

Nooted's change requests flow one way: a person leaves a note, an agent reads it and may flip a status. There is no way to talk it through ("do you mean the header or the footer?"), for the agent to show what it did, or for the person to say "yes, ship it" in a way that is distinct from an agent marking something done. A local agent runner (a separate, later change) needs these primitives, and they need to be safe first: request text is untrusted, so approval must be something only a signed-in human can give and releasing must not be reachable through MCP.

## What Changes

- Each feedback item gets a **comment thread**. Comments are written by project members in the console (author kind `user`) or by agents over MCP (author kind `agent`, labelled with the connected client's name).
- Agent comments can carry **image attachments** (screenshots) that the console shows inline and agents get back when they read the thread. Comments reference them as `[img1]`, `[img2]`, like notes reference captures as `[n]`.
- An item can carry a **preview URL** (an https link to a running version of the change), set by an agent and shown in the console.
- New status **`approved`**, reachable only through an **Approve** action in the console by a signed-in project member. Agents can never set it. Approval is automatically withdrawn if the agent changes the item afterwards, so what was approved is what is current.
- New MCP tools: `add_comment`, `upload_attachment`, `set_preview_url`, `list_changes` (items with activity since a timestamp, oldest first, for a polling runner). `get_feedback` includes the thread, preview URL and approval in its digest.
- New OAuth scope **`feedback.collaborate`** gates all of the above writes. It is opt-in: it is not part of the default scope set, and `feedback.write` does not imply it.
- MCP gets **no** tool that merges, pushes or releases, and none that can set `approved`.

## Capabilities

### New Capabilities
- `feedback-comments`: the per-item comment thread, image attachments, and how they are shown and stored.
- `feedback-approval`: the `approved` state, the human-only Approve action, withdrawal on later agent changes, and the preview URL.

### Modified Capabilities
- `mcp-server`: new tools, the thread/preview/approval in the digest, and `set_feedback_status` refusing `approved`.
- `mcp-authorization`: the `feedback.collaborate` scope, advertised in discovery, shown on consent, and excluded from the default grant.
- `feedback-status`: the defined statuses gain `approved`, which only the Approve action may set.

## Impact

- **Server** (`apps/server`): migration for `feedback_comments`, `comment_attachments`, and new columns on `feedback_items` (`updated_at`, `preview_url`, `approved_by`, `approved_at`); new console routes for comments, attachments and approve; new MCP tools; OAuth scope list and consent copy.
- **Shared** (`packages/shared`): status list and labels, an agent-settable subset.
- **Web** (`apps/web`): thread, composer, inline images, Approve button and preview link on the item page; status chip for `approved`.
- **Blobs**: attachments live in the existing blob store under their own prefix; removed with their item and by project retention.
- **Out of scope**: the runner daemon, worktrees, tunnels, merging or releasing (the next change); image attachments on human comments; editing or deleting comments; notifications.
