# Proposal

## Why

A quick tunnel gets a brand-new `*.trycloudflare.com` name for every preview, and that name can take minutes to appear in DNS. In the first real release its preview was marked "Not responding" although it worked a little later; in a separate check two new names still did not exist at Cloudflare's own name servers after 40 seconds. A wildcard record on a domain the user owns already covers every name, so a preview can be reachable as soon as its dev server is up.

## What Changes

- The runner config gets an optional `previewDomain` (a domain and the credentials file of a named Cloudflare tunnel). Without it, quick tunnels work as today.
- With it, each request gets its own address, `https://nooted-<random>.<domain>`, where the random part carries 128 bits from a cryptographic source. The address stays the same for that request, also across runner restarts, and is never reused.
- One `cloudflared` process serves all previews. It hands requests to a small router inside the runner, which passes each address to the right dev server, WebSockets included. Any other address gets the same plain "no preview here" page.
- Preview commands get `NOOTED_PREVIEW_HOST`, so an app can allow exactly its own host name.
- `run` checks the domain at startup and `doctor` checks it on request; both say what is wrong.
- Quick tunnels: a preview marked "Not responding" after 90 seconds keeps being checked and becomes "Ready" when it answers.

## Capabilities

### New Capabilities
- `runner-preview-domain`: public preview addresses on a domain the user owns: configuration, address format and lifetime, routing, and checks.

### Modified Capabilities
- `runner-preview`: the quick tunnel becomes the fallback when no preview domain is configured, and an address that answers late becomes ready.

## Impact

- `apps/runner`: config, tunnel, new router, orchestrator, state (one new field), runtime, doctor, init prompt. README.
- No change to the Nooted server, console or SDK: preview addresses are opaque to them, and preview tokens are bound to the exact address.
- The user creates a tunnel and one wildcard DNS record once. Apps with a host allowlist must allow the new host name (Bung: `vite.config.ts`).
