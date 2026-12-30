# Design

## Context

See proposal.md for motivation. Observed:
- `tunnel.ts` starts one `cloudflared` per preview; `open({ port, logSink, onUrl })` reports an address, and `onTunnelUrl` in the orchestrator publishes it and waits with `waitForTunnel`. A preview domain fits behind the same interface.
- The user bought `1100730.xyz` for previews only, so nothing else shares it. `nihlen.dev` was considered first but has about 35 other records.
- The Cloudflare account has one live tunnel, `home`, used by other services. It must not be touched.
- `trackedRequest.previewUrl` is cleared when processes stop, so it cannot carry a lasting address.

## Goals / Non-Goals

**Goals:**
- No waiting for a new DNS name. Same setup on a workstation and later in a container.

**Non-Goals:**
- A login in front of previews (Cloudflare Access can be added on the domain without runner changes).
- Creating the tunnel or DNS record for the user; several preview domains; several runners on one tunnel.

## Decisions

**A named tunnel with a credentials file, run by the runner.** `cloudflared tunnel --no-autoupdate --config <file without settings in the state folder> run --credentials-file <file> --url http://127.0.0.1:<router port> <tunnel id>`; the id comes from the credentials file. The explicit config keeps a personal `~/.cloudflared/config.yml` from adding rules. Alternative: a dashboard-managed tunnel with a token. Rejected: its target port lives in the dashboard, so it must be fixed and kept in step by hand. In a container the file is a mounted secret.

**A router in the runner instead of one tunnel or one DNS record per preview.** Changing a named tunnel's rules means restarting it, and per-preview records bring back the wait. The router is a plain `node:http` server on `127.0.0.1` with a free port: look up the Host in a map, pipe the request to `127.0.0.1:<slot port>`, and pipe sockets on `upgrade`. No new dependency. Hop-by-hop headers are dropped, Host is kept so origin checks in apps still match. No timeout on open streams; a client that goes away closes its upstream.

**Address: `nooted-` plus 26 characters of lowercase base32 from `crypto.randomBytes(16)`** (128 bits, 33 characters, inside the 63-character DNS limit and safe in case-insensitive names). A DNS wildcard cannot match only `nooted-*`, so the record is `*.<domain>` and the router refuses everything it does not know. Stored as `previewHost` on the tracked request, created when the first preview starts, dropped with the request. Existing state files load with the field absent.

**One level only.** `*.1100730.xyz`, not `*.preview.1100730.xyz`: Cloudflare's free certificate covers one level.

**Startup check through a reserved route.** The runner makes up a one-time `nooted-<random>` name whose only answer is a nonce, and fetches it over the public address. The right nonce means everything works; the 404 page of another runner, a DNS failure and Cloudflare's not-connected page each give their own message. It runs in the background with a few retries, so startup is not delayed. `doctor` runs in a separate process, so it uses the preview's own address and otherwise tells whether an unused name reaches a Nooted runner.

**A wildcard, not a record per preview.** Records made on the fly need a Cloudflare token that can edit the whole zone, kept on the machine where agents run code; they also leave leftovers after a crash.

**No silent fallback to quick tunnels.** It would hide a broken setup and bring back slow, changing addresses.

**No caching at Cloudflare's edge.** On one's own domain Cloudflare caches scripts, styles and images unless the app says otherwise, so a preview could show the old version after a change. The router adds `Cloudflare-CDN-Cache-Control: no-store` to every answer, which leaves the browser's own caching to the app.

**A leftover `cloudflared` is stopped at startup.** A runner that is killed outright leaves it connected with nothing behind it, and Cloudflare keeps sending it some visitors. The process id is kept next to the config file; it is only stopped if its command line has this runner's config file and tunnel id and its runner is gone.

**Late answers.** After the 90-second limit `waitForTunnel` continues every 15 seconds, under the same abort signal, so teardown and newer addresses still cancel it. `canSetPreviewUrl` still guards approved requests.

## Risks / Trade-offs

- [Anyone with a link can open the preview] → As today. 128 random bits cannot be guessed; the address ends with the request.
- [Previews on one domain count as the same site, so one can set cookies that others see] → Use a domain that hosts nothing else, as here. Documented.
- [The wildcard also catches names without a record of their own] → Existing records win over it, so they keep working. Typos and names whose record is removed later show the 404 page.
- [One tunnel is a single point of failure] → It is restarted automatically and addresses survive.
- [Two runners on one tunnel would get each other's visitors] → Startup warning; documented for the move to the cluster.
- [cloudflared at debug level logs request headers] → The runner never raises the log level.
- [Wildcard certificate for the domain not yet verified] → The setup steps end with a check before the config is changed.

## Migration Plan

1. The user creates the tunnel `nooted-previews` and the proxied record `*.1100730.xyz` → `<tunnel id>.cfargotunnel.com` in the dashboard. `cloudflared tunnel route dns` is not used in the guide: it works on the zone that was chosen at login, which may be another domain.
2. Bung allows `NOOTED_PREVIEW_HOST` next to `.trycloudflare.com`.
3. The user adds `previewDomain` to the runner config and restarts. Requests in review get a new address once.

Rollback: remove `previewDomain` and restart.
