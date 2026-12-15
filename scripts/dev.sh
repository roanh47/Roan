#!/usr/bin/env bash
# Build the daemon, run it against a throwaway ROAN_HOME, print the control
# port it actually bound, and follow its log until ctrl-c stops it.
#
#   scripts/dev.sh            build and run (ROAN_PORT overrides the port;
#                             the default asks the kernel for a free one)
#   scripts/dev.sh --dry-run  check prerequisites and print what would run,
#                             without building or starting anything
#   scripts/dev.sh --help     this text
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

usage() {
  sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# Prerequisites, checked before any build so a fresh checkout fails with
# the command that fixes it instead of a missing-tsc stack. Node 22.13 is
# the floor: src/chain/store.ts imports node:sqlite, unflagged from there.
preflight() {
  local ok=1
  if ! command -v node >/dev/null 2>&1; then
    echo "dev.sh: node not found; install Node 22.13 or newer" >&2
    ok=0
  elif ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)'; then
    echo "dev.sh: node $(node --version) is too old; Roan needs Node 22.13 or newer (node:sqlite)" >&2
    ok=0
  fi
  if [ ! -d node_modules/typescript ] || [ ! -d node_modules/ws ]; then
    echo "dev.sh: dependencies not installed; run: npm ci" >&2
    ok=0
  fi
  [ "$ok" = 1 ]
}

case "${1:-}" in
  -h|--help)
    usage
    exit 0
    ;;
  --dry-run)
    preflight
    echo "dev.sh dry run: node $(node --version), dependencies present"
    echo "would run: npm run build"
    echo "would run: ROAN_HOME=<throwaway temp dir> ROAN_PORT=${ROAN_PORT:-0} node dist/daemon/main.js"
    if [ -f web/dist/index.html ]; then
      echo "web UI: web/dist present, the daemon would serve it"
    else
      echo "web UI: web/dist missing, / would answer 503; build it with:"
      echo "  npm --prefix web ci && npm --prefix web run build"
    fi
    exit 0
    ;;
  "")
    ;;
  *)
    echo "dev.sh: unknown argument $1 (try --help)" >&2
    exit 2
    ;;
esac

preflight
npm run build

ROAN_HOME="$(mktemp -d "${TMPDIR:-/tmp}/roan-dev.XXXXXX")"
LOG="$ROAN_HOME/daemon.log"
export ROAN_HOME
# 0 asks the kernel for a free port, so a daemon already on 6769 is not in the way.
# One port serves the web UI, the control socket (/ws) and peers (/peer).
export ROAN_PORT="${ROAN_PORT:-0}"

node dist/daemon/main.js >"$LOG" 2>&1 &
PID=$!
TAIL_PID=""

cleanup() {
  if [ -n "$TAIL_PID" ]; then
    kill "$TAIL_PID" 2>/dev/null || true
    wait "$TAIL_PID" 2>/dev/null || true
  fi
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  rm -rf "$ROAN_HOME"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The daemon prints "port N" on stderr once it is listening.
port=""
for _ in $(seq 1 100); do
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "dev.sh: daemon exited during startup" >&2
    cat "$LOG" >&2
    exit 1
  fi
  port="$(grep -oE 'port [0-9]+' "$LOG" 2>/dev/null | head -n 1 | grep -oE '[0-9]+' || true)"
  [ -n "$port" ] && break
  sleep 0.1
done
if [ -z "$port" ]; then
  echo "dev.sh: daemon did not report a control port within 10s" >&2
  cat "$LOG" >&2
  exit 1
fi

echo "roan dev: ROAN_HOME=$ROAN_HOME"
echo "roan dev: one port $port  —  UI http://127.0.0.1:$port/  socket ws://127.0.0.1:$port/ws  peers /peer"
if [ ! -f web/dist/index.html ]; then
  echo "roan dev: web/dist is not built, so / answers 503 (the socket still works)."
  echo "roan dev: build the UI with: npm --prefix web ci && npm --prefix web run build"
fi
echo "roan dev: following $LOG — ctrl-c stops the daemon"
echo

# --pid makes tail exit when the daemon does, instead of hanging forever.
# Tail runs in the background so the shell is not blocked in a foreground
# command: bash only runs a signal trap once the foreground job returns, and
# `tail -f` never does. `wait` is interrupted by a signal, so ctrl-c reaches
# the trap immediately and cleanup stops both the tail and the daemon.
tail -n +1 -f --pid="$PID" "$LOG" &
TAIL_PID=$!
wait "$TAIL_PID" || true
if ! kill -0 "$PID" 2>/dev/null; then
  code=0
  wait "$PID" 2>/dev/null || code=$?
  echo "roan dev: daemon exited (status $code)" >&2
fi
