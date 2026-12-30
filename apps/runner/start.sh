#!/bin/sh
# The runner image's `nooted-runner` command: `claude`, `git` and `sh` run as themselves, the rest goes to the runner.
set -eu

case "${1:-}" in
  claude | git | sh) exec "$@" ;;
esac

# The runner's command is the first argument that is neither an option nor an option's value.
command=''
skip=''
for arg in "$@"; do
  if [ -n "$skip" ]; then
    skip=''
    continue
  fi
  case "$arg" in
    --config | --project | --origin) skip=1 ;;
    -*) ;;
    *)
      command=$arg
      break
      ;;
  esac
done

if [ "$command" = run ]; then
  # One runner per data volume. The kernel drops the lock when its holder ends, however it ends. `exec` below hands the
  # open file to the runner itself, and Node does not pass it on to the processes it starts.
  exec 9>>/data/runner.lock
  if ! flock -n 9; then
    echo 'nooted-runner: a runner is already running on this data volume.' >&2
    exit 1
  fi
  # A heartbeat left by the last container would report this one healthy before its first pass.
  rm -f "$HOME/.local/state/nooted-runner/heartbeat"
  # Put the image's pnpm in corepack's cache on the volume, once per version. Repos that name another version still get it.
  cache=$HOME/.cache/node/corepack
  for seed in /opt/corepack/v1/pnpm/*; do
    dir=$cache/v1/pnpm/${seed##*/}
    if [ ! -d "$dir" ]; then
      mkdir -p "$cache/v1/pnpm"
      rm -rf "$dir.part"
      cp -R "$seed" "$dir.part"
      mv "$dir.part" "$dir"
      cp /opt/corepack/lastKnownGood.json "$cache/"
    fi
  done
fi

exec node /app/apps/runner/src/cli.ts "$@"
