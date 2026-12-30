## Why

The console doesn't say what needs you, and the next step is buried in a side panel. The report window covers the app and looks unrelated to the console. The design canvas "Quiet" and "Report window, docked" answers both. This change builds it, one branch per part, and leaves the other screens as they are.

## What Changes

1. **Foundation** (`ui-1-foundation`): shared colour and size tokens, one status module that turns a request's state into title, text, icon and main button, and one set of icons.
2. **Request page** (`ui-2-request-page`): a new page with a sidebar grouped by what needs you, one box with the status and the next step, and the thread split into rounds. Built with Tailwind, Base UI and Inter next to the existing Material UI screens. The server starts recording who started, approved and reopened a request, because rounds can't be shown without it.
3. **Report bar** (`ui-3-report-bar`): the floating button and window become a bar docked to an edge, with a drawer.

## What the design needs that the backend lacks

Built here, because the page would be wrong without it:

| Need | What is added |
|---|---|
| Rounds, "Malcolm approved round 2 at 22:52", an approval withdrawn by the agent | A `status_events` table, written with every status change. Requests from before it have no rounds and show one conversation |
| "Approved without a preview" in the thread | The server notes on the approval whether a working preview existed |

Not built. The page leaves these out or says less, and never shows made-up state:

| Need | Today | What the UI does meanwhile |
|---|---|---|
| Live on dev / in production, "On dev only" group, per-project release model | Nothing reports deployments | Says "Merged". The status module already has the wording for both release models |
| Answer buttons under the agent's question | The agent writes plain text | An answer field only |
| Preview server state, Restart preview, last log lines | Only connecting, ready or not responding | "Try again" posts a comment, which is what makes the runner retry today |
| Screenshots in a console comment | Only the agent can attach images | No + button; captures come from the preview |
| Send an answer and start work in one step | Two calls | The comment is sent first, then the status |
| Short titles | Requests have only a note | The note's first sentence |
| Round, thread and Approve on the preview's report bar | A preview link may only send reports | The bar says that reports go to the request being reviewed |
| Replay of the last 10 minutes | No attachments from the app | Left out |
| Drag to mark an area | Only elements can be marked | "Tap what you mean", without the word drag |
| "The agent reads it and replies" after sending | The bar can't know whether an agent is connected | Says only that nothing changes until someone starts the work |
| Name of the app at sign-in, "Renew access" on a preview | The bar isn't told either | "Use your nooted account", "Open the preview again from nooted" |
| Pause, usage limits, models, Discord | Nothing | Not in this change |

## Capabilities

### New Capabilities
- `request-status`: how a request's state is worded, and which action comes first.
- `request-page`: the sidebar, status box and rounds.
- `sdk-report-bar`: the docked bar and its drawer.

### Modified Capabilities
- `feedback-status`: status changes are recorded with who made them.
- `sdk-report-window`, `sdk-triggers`, `sdk-captures`: the window and floating button give way to the bar. This also replaces the bubble from `minimize-report-window`; archive that change before this one.

## Impact

- `packages/shared`: `tokens.css`, `request-status.ts`, `rounds.ts`, `icons.ts`.
- `apps/server`: migration `010_status_events`, `history` in the request detail.
- `apps/web`: new dependencies `tailwindcss`, `@base-ui/react`, `@fontsource-variable/inter`; the old request page and its Material UI parts go.
- `packages/sdk`: the UI folder; capture, sign-in and upload code stay.
