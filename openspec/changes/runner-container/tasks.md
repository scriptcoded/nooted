# Tasks

## 1. Runner code

- [x] 1.1 `commandEnv` drops `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the base environment only; verify in `procs.test.ts`, including a manifest `env` that sets one, and in `agent.test.ts` that agent turns still get them
- [x] 1.2 `NOOTED_CHROMIUM_PATH` is used when the config has no `chromiumPath`; verify in `config.test.ts` or `runtime.test.ts` that the config wins over it
- [x] 1.3 The loop touches `<stateDir>/heartbeat` after each completed pass; verify in `orchestrator.test.ts`, including a pass where Nooted is unreachable and one while a turn is running

## 2. Image

- [x] 2.1 `apps/runner/Dockerfile` with the tools, versions and environment in design.md, user `node`, `tini`, `/data` volume; verify with `docker build` and `--version` of each tool, and that the build fails when the Chromium version and `playwright-core` differ
- [x] 2.2 Start script: `flock` for `run`, other commands pass through, and `claude`, `git` and `sh` can be run; verify with two containers on one volume, `status` beside a running one, and a start after `docker kill`
- [x] 2.3 `HEALTHCHECK` on the heartbeat; verify healthy while running and unhealthy after `kill -STOP` of the runner for over two minutes
- [ ] 2.4 Verify the restrictions: `--read-only`, `--cap-drop=ALL`, `--security-opt no-new-privileges`, `/tmp` tmpfs with exec; inside, clone a test repo, create a worktree with `wt`, run `npm ci`, take a screenshot, install and launch another Playwright version's browser, and open a quick tunnel
  - Open: all verified except a request through the quick tunnel. It registered, but its host name did not resolve, from the container and from the host alike
- [x] 2.5 `.github/workflows/image.yml` builds and publishes `nooted-runner`; verify with `actionlint` if available and a local build with the same arguments; the first push by the owner confirms the rest

## 3. Guide

- [ ] 3.1 `docs/runner-container.md`: build or pull, the `docker run` command, sign-ins, git token, config, tunnel file, moving from a host runner, extending the image, the Security and Kubernetes sections from design.md; link from the README; verify that every command in it has been run as written
  - Open: written and linked. The commands marked in the guide (sign-ins, `ls-remote`, `adopt`, `pull`, `doctor` on a request) have not been run

## 4. Together

- [x] 4.1 `pnpm typecheck` and `pnpm -r test` pass
- [ ] 4.2 With the owner, who stops the host runner and signs in: follow the guide on an empty volume and take one real request to release; record whether `claude auth login` and the Nooted server were reachable from the container
- [ ] 4.3 On that container, check `docker stop` during an implementing turn and `docker kill` during release tests recover as specified; then check `claude -p "/usage"` with a `setup-token` and tell the result to `usage-limits`
