# syntax=docker/dockerfile:1
# The runner as a container. Build from the repository root: docker build -f apps/runner/Dockerfile .
# See docs/runner-container.md. linux/amd64 only.

# Versions. NODE_VERSION is in the base image's tag; PNPM_VERSION and PLAYWRIGHT_VERSION are checked against the repo below.
ARG NODE_VERSION=26.15.1
ARG COREPACK_VERSION=0.37.0
ARG PNPM_VERSION=12.3.4
ARG CLAUDE_CODE_VERSION=2.1.358
ARG PLAYWRIGHT_VERSION=1.64.1
# From https://github.com/max-sixty/worktrunk/releases and https://github.com/cloudflare/cloudflared/releases
ARG WORKTRUNK_VERSION=0.83.0
ARG WORKTRUNK_SHA256=e0dd5e5eb365890ddc7b255183c227e441fbb7da04cab5b72e54fa80fd21818b
ARG CLOUDFLARED_VERSION=2026.12.2
ARG CLOUDFLARED_SHA256=758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2

# Trixie, not bookworm: worktrunk needs git 2.43 or newer, and bookworm has 2.39.
FROM node:${NODE_VERSION}-trixie-slim AS base
ARG COREPACK_VERSION
RUN npm install -g corepack@$COREPACK_VERSION && corepack enable
WORKDIR /app

# The production dependencies of the runner and of the shared package that it imports; it runs their .ts files, so there
# is nothing to build.
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/runner/package.json apps/runner/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
RUN pnpm install --frozen-lockfile --prod --filter @nooted/runner...
COPY packages/shared/src packages/shared/src
COPY apps/runner/src apps/runner/src

FROM base AS runtime

# What the runner calls (git, ps, flock, tini) and a toolchain for repos whose dependencies compile.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl git openssh-client procps python3 tini util-linux xz-utils \
  && rm -rf /var/lib/apt/lists/*

# pnpm, with the native program that it downloads on first use, so that a container can put it in the cache on its
# volume without a network. PNPM_VERSION must match the repo's packageManager.
ARG PNPM_VERSION
COPY package.json /tmp/repo-package.json
RUN pinned=$(node -p "require('/tmp/repo-package.json').packageManager") \
  && { [ "$pinned" = "pnpm@$PNPM_VERSION" ] || { echo "packageManager is $pinned, PNPM_VERSION is $PNPM_VERSION" >&2; exit 1; }; } \
  && export COREPACK_HOME=/opt/corepack HOME=/tmp/home \
  && corepack install -g "pnpm@$PNPM_VERSION" \
  && cd /tmp && [ "$(pnpm --version)" = "$PNPM_VERSION" ] \
  && chmod -R a+rX /opt/corepack \
  && rm -rf /tmp/home /tmp/repo-package.json

ARG CLAUDE_CODE_VERSION
RUN npm install -g @anthropic-ai/claude-code@$CLAUDE_CODE_VERSION && rm -rf /root/.npm && claude --version

ARG WORKTRUNK_VERSION
ARG WORKTRUNK_SHA256
ARG CLOUDFLARED_VERSION
ARG CLOUDFLARED_SHA256
RUN mkdir /tmp/dl && cd /tmp/dl \
  && curl -fsSL -o wt.tar.xz https://github.com/max-sixty/worktrunk/releases/download/v$WORKTRUNK_VERSION/worktrunk-x86_64-unknown-linux-musl.tar.xz \
  && curl -fsSL -o cloudflared https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/cloudflared-linux-amd64 \
  && printf '%s  wt.tar.xz\n%s  cloudflared\n' "$WORKTRUNK_SHA256" "$CLOUDFLARED_SHA256" | sha256sum -c - \
  && tar -xJf wt.tar.xz \
  && install -m 755 worktrunk-x86_64-unknown-linux-musl/wt cloudflared /usr/local/bin/ \
  && cd / && rm -rf /tmp/dl

# Chromium (headless shell) for screenshots, and the system libraries and fonts that it and a repo's own browser tests
# need: a repo cannot install those. PLAYWRIGHT_BROWSERS_PATH is set for this step only, so a repo's tools download
# their own browsers to the volume. PLAYWRIGHT_VERSION must match the runner's playwright-core; the build checks it below.
ARG PLAYWRIGHT_VERSION
RUN export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
  && npx --yes playwright-core@$PLAYWRIGHT_VERSION install-deps chromium \
  && npx --yes playwright-core@$PLAYWRIGHT_VERSION install chromium-headless-shell \
  && ln -s "$(find /opt/ms-playwright -type f \( -name chrome-headless-shell -o -name headless_shell \) -print -quit)" /opt/chromium-headless-shell \
  && test -x /opt/chromium-headless-shell \
  && chmod -R a+rX /opt/ms-playwright \
  && rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache

COPY --from=build /app /app
RUN installed=$(node -p "require('/app/apps/runner/node_modules/playwright-core/package.json').version") \
  && [ "$installed" = "$PLAYWRIGHT_VERSION" ] || { echo "playwright-core is $installed, PLAYWRIGHT_VERSION is $PLAYWRIGHT_VERSION" >&2; exit 1; }
COPY --chmod=755 apps/runner/start.sh /usr/local/bin/nooted-runner
# A file that the runner imports and that is not copied above must fail the build, not the first start.
RUN nooted-runner --help > /dev/null

# Everything the runner keeps is on /data. The folders are made here so that a new volume starts with them owned by
# node: Docker would otherwise create the parents of a mounted config file as root. /data is also node's home in
# /etc/passwd, which is where ssh looks for keys; it does not read HOME.
RUN mkdir -p /data/.claude /data/.config/nooted-runner /data/.local/state && chown -R node:node /data \
  && usermod -d /data node
VOLUME /data

# No NODE_ENV: it would make a repo's `npm ci` leave out its development dependencies.
ENV HOME=/data \
  LANG=C.UTF-8 \
  CLAUDE_CONFIG_DIR=/data/.claude \
  NOOTED_CHROMIUM_PATH=/opt/chromium-headless-shell \
  DISABLE_AUTOUPDATER=1 \
  COREPACK_DEFAULT_TO_LATEST=0 \
  COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# Set late so a new revision does not invalidate the layers above.
ARG REVISION
ARG VERSION
ARG SOURCE
LABEL org.opencontainers.image.revision=$REVISION \
  org.opencontainers.image.version=$VERSION \
  org.opencontainers.image.source=$SOURCE

# The loop touches the heartbeat after each pass. The start period covers the first clones.
HEALTHCHECK --interval=30s --timeout=10s --start-period=15m --retries=1 \
  CMD t=$(stat -c %Y "$HOME/.local/state/nooted-runner/heartbeat") && [ $(($(date +%s) - t)) -lt 120 ]

USER node
WORKDIR /data
ENTRYPOINT ["/usr/bin/tini", "--", "nooted-runner"]
CMD ["run"]
