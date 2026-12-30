# Tasks

## 1. Addresses and routing

- [x] 1.1 Config: optional strict `previewDomain { domain, credentialsFile }`; validate the domain and that the credentials file is readable JSON with a tunnel id; errors name the field and never print contents. Tests.
- [x] 1.2 `previewHost` on tracked requests (optional when loading old state); generator with 128 random bits. Tests for format, uniqueness and old state files.
- [x] 1.3 Router: register/unregister host → port, HTTP and WebSocket passthrough, streaming, 404 and 502 pages, noindex header, bound to 127.0.0.1. Tests with real local servers, including a WebSocket and an aborted client.

## 2. Tunnel

- [x] 2.1 Shared named tunnel behind the existing `TunnelManager` interface: started once, restarted on exit, closed on shutdown; `open` registers a route, `close` removes it. Tests with a stub `cloudflared`.
- [x] 2.2 Orchestrator and runtime: choose the manager by config, keep the address across restarts, set `NOOTED_PREVIEW_HOST` for all preview commands, include the address in the screenshot tool's allowed origins. Tests including recovery and teardown.
- [x] 2.3 Keep checking after "Not responding" and flip to "Ready". Tests: late answer, teardown while checking, newer address, approved request.

## 3. Checks and guidance

- [x] 3.1 Startup check with separate messages for DNS, tunnel not connected, other runner and other answer. Tests.
- [x] 3.2 `doctor` reports the preview domain. Tests.
- [x] 3.3 `init` prompt mentions `NOOTED_PREVIEW_HOST` and both kinds of address. README: setup steps, `previewDomain`, cookie note, one runner per tunnel, Vite example.

## 4. Verification

- [x] 4.1 Full runner suite and workspace typecheck pass; e2e with a stub tunnel serves two previews at once.
- [x] 4.2 Bung's `vite.config.ts` allows `NOOTED_PREVIEW_HOST`, on a branch for the user to review.
- [ ] 4.3 With the user's tunnel in place: measure time from dev server ready to publicly reachable, and play a round in Bung over the preview address (WebSocket included).
