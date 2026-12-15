#!/usr/bin/env bash
# End-to-end smoke test: build, stub model, daemon on a temp home, create a
# chain, send a message, assert the chain grew. No real API key, no network.
#
#   scripts/smoke.sh            run it (KEEP=1 keeps the temp dir)
#   scripts/smoke.sh --dry-run  check prerequisites and print what would
#                               run, without building or starting anything
#   scripts/smoke.sh --help     this text
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# Same prerequisites as dev.sh, checked first so a fresh checkout fails
# with the fixing command instead of a missing-tsc stack.
preflight() {
  local ok=1
  if ! command -v node >/dev/null 2>&1; then
    echo "smoke.sh: node not found; install Node 22.13 or newer" >&2
    ok=0
  elif ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)'; then
    echo "smoke.sh: node $(node --version) is too old; Roan needs Node 22.13 or newer (node:sqlite)" >&2
    ok=0
  fi
  if [ ! -d "$ROOT/node_modules/typescript" ] || [ ! -d "$ROOT/node_modules/ws" ]; then
    echo "smoke.sh: dependencies not installed; run: npm ci" >&2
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
    echo "smoke.sh dry run: node $(node --version), dependencies present"
    echo "would run: npm run build, a stub model on loopback, the daemon on a"
    echo "throwaway ROAN_HOME, create a chain over the authenticated control"
    echo "socket, send one message, and assert the chain grew. No network,"
    echo "no real API key, nothing outside the temp dir is touched."
    exit 0
    ;;
  "")
    ;;
  *)
    echo "smoke.sh: unknown argument $1 (try --help)" >&2
    exit 2
    ;;
esac

preflight
TMP="$(mktemp -d "${TMPDIR:-/tmp}/roan-smoke.XXXXXX")"
DAEMON_PID=""
STUB_PID=""

cleanup() {
  set +e
  [ -n "$DAEMON_PID" ] && kill "$DAEMON_PID" 2>/dev/null
  [ -n "$STUB_PID" ] && kill "$STUB_PID" 2>/dev/null
  wait 2>/dev/null
  if [ "${KEEP:-0}" = "1" ]; then
    echo "kept temp dir: $TMP"
  else
    rm -rf "$TMP"
  fi
}
trap cleanup EXIT

free_port() {
  node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

wait_for_port() {
  local port="$1" i
  for i in $(seq 1 200); do
    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      return 0
    fi
    sleep 0.05
  done
  return 1
}

echo "==> build"
(cd "$ROOT" && npm run build >/dev/null)

echo "==> stub model server"
MODEL_PORT="$(free_port)"
CONTROL_PORT="$(free_port)"
HITS="$TMP/model-hits"
: >"$HITS"

cat >"$TMP/stub-model.cjs" <<'NODE'
const http = require("node:http");
const fs = require("node:fs");
const port = Number(process.argv[2]);
const hitsFile = process.argv[3];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    try {
      JSON.parse(body);
    } catch {
      res.writeHead(400).end("bad json");
      return;
    }
    fs.appendFileSync(hitsFile, "hit\n");
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
    send({ choices: [{ index: 0, delta: { role: "assistant" } }] });
    send({ choices: [{ index: 0, delta: { content: "pong from the stub" } }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
server.listen(port, "127.0.0.1", () => process.stderr.write(`stub model on ${port}\n`));
NODE

node "$TMP/stub-model.cjs" "$MODEL_PORT" "$HITS" 2>"$TMP/stub.log" &
STUB_PID=$!
wait_for_port "$MODEL_PORT" || { echo "stub model did not start"; exit 1; }

echo "==> temp home and config"
HOME_DIR="$TMP/home"
mkdir -p "$HOME_DIR"
cat >"$HOME_DIR/config.json" <<JSON
{"provider":"openai","baseUrl":"http://127.0.0.1:$MODEL_PORT/v1","model":"stub-model","apiKey":""}
JSON

echo "==> start daemon (control port $CONTROL_PORT)"
ROAN_HOME="$HOME_DIR" ROAN_PORT="$CONTROL_PORT" \
  node "$ROOT/dist/daemon/main.js" >"$TMP/daemon.log" 2>&1 &
DAEMON_PID=$!
wait_for_port "$CONTROL_PORT" || {
  echo "daemon did not start"
  cat "$TMP/daemon.log"
  exit 1
}

echo "==> create chain, send message, check the chain"
cat >"$TMP/client.cjs" <<'NODE'
const fs = require("node:fs");
const WebSocket = require("ws");

const port = Number(process.argv[2]);
// The control socket requires the per-device credential the daemon wrote
// into the temp home on first start, presented as a subprotocol exactly
// as the app, CLI and SDK present it. Without it the upgrade is refused
// 401 and this smoke proves nothing.
const controlToken = fs.readFileSync(process.argv[3], "utf8").trim();
const queue = [];
const waiters = [];
let failure = null;
let finished = false;

const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["roan-control", controlToken]);

function feed(message) {
  queue.push(message);
  for (let i = waiters.length - 1; i >= 0; i--) {
    const waiter = waiters[i];
    const found = queue.find(waiter.pred);
    if (found) {
      queue.splice(queue.indexOf(found), 1);
      waiters.splice(i, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(found);
    }
  }
}

function next(pred, label, ms = 20000) {
  const found = queue.find(pred);
  if (found) {
    queue.splice(queue.indexOf(found), 1);
    return Promise.resolve(found);
  }
  return new Promise((resolve, reject) => {
    const waiter = { pred, resolve };
    waiter.timer = setTimeout(() => {
      const at = waiters.indexOf(waiter);
      if (at >= 0) waiters.splice(at, 1);
      reject(new Error(`timed out waiting for ${label}`));
    }, ms);
    waiters.push(waiter);
  });
}

ws.on("message", (raw) => {
  let message;
  try {
    message = JSON.parse(String(raw));
  } catch {
    return;
  }
  feed(message);
});
ws.on("error", (err) => {
  failure = err;
  if (!finished) {
    // A refused upgrade must fail the smoke loudly, not let the process
    // drain its handles and exit 0 with no result.
    console.error(`smoke failed: websocket error: ${err.message}`);
    process.exit(1);
  }
});
ws.on("close", () => {
  if (!finished) {
    console.error("smoke failed: websocket closed before the chain check finished");
    process.exit(1);
  }
});

ws.on("open", async () => {
  try {
    const first = await next((m) => m.t === "state", "initial state");
    if (first.data.onboarding !== true) throw new Error("expected onboarding state on an empty home");
    if (first.data.chain !== null) throw new Error("expected no chain yet");

    ws.send(JSON.stringify({ t: "create_chain" }));
    const created = await next((m) => m.t === "chain", "chain response");
    if (!created.chain) throw new Error("create_chain returned no chain id");
    if (!created.node) throw new Error("create_chain returned no node id");
    if (!created.invite) throw new Error("create_chain returned no invite code");

    const afterCreate = await next(
      (m) => m.t === "state" && m.data.chain === created.chain,
      "state for the new chain",
    );
    const before = afterCreate.data.head;

    ws.send(
      JSON.stringify({
        t: "append",
        event: { type: "message", data: { text: "ping" } },
      }),
    );

    const message = await next(
      (m) => m.t === "append" && m.event.type === "message",
      "message append",
    );
    const assistant = await next(
      (m) => m.t === "append" && m.event.type === "assistant",
      "assistant append",
    );
    const text = assistant.event.data && assistant.event.data.text;
    if (text !== "pong from the stub") {
      throw new Error(`assistant text was ${JSON.stringify(text)}, expected "pong from the stub"`);
    }

    ws.send(JSON.stringify({ t: "state" }));
    const after = await next(
      (m) => m.t === "state" && m.data.chain === created.chain && m.data.head >= assistant.event.seq,
      "final state past the answer",
    );
    const afterHead = after.data.head;

    if (!(afterHead > before)) throw new Error(`chain did not grow: ${before} -> ${afterHead}`);
    if (afterHead < 4) throw new Error(`expected at least 4 events, got ${afterHead}`);
    // Not before + 1: creating the conversation and naming it append
    // session/title events between the greeting head and the message.
    // What must hold is order: the message lands after the head the
    // greeting reported, and the answer after the message.
    if (!(message.event.seq > before)) {
      throw new Error(`message seq ${message.event.seq}, expected past head ${before}`);
    }
    if (!(assistant.event.seq > message.event.seq)) {
      throw new Error(
        `assistant seq ${assistant.event.seq}, expected past message ${message.event.seq}`,
      );
    }

    console.log(
      JSON.stringify({
        chain: created.chain,
        node: created.node,
        before,
        after: afterHead,
        assistant: text,
      }),
    );
    finished = true;
    ws.close();
    setTimeout(() => process.exit(0), 50);
  } catch (err) {
    finished = true;
    console.error(`smoke failed: ${err instanceof Error ? err.message : String(err)}`);
    ws.close();
    setTimeout(() => process.exit(1), 50);
  }
});

setTimeout(() => {
  if (failure) console.error(`websocket error: ${failure.message}`);
  console.error("smoke failed: timed out after 30s");
  process.exit(1);
}, 30000).unref();
NODE

RESULT="$(NODE_PATH="$ROOT/node_modules" node "$TMP/client.cjs" "$CONTROL_PORT" "$HOME_DIR/secrets/control-token")"
echo "$RESULT"
if [ -z "$RESULT" ]; then
  echo "smoke client produced no result"
  cat "$TMP/daemon.log" >&2
  exit 1
fi

HITS_COUNT="$(wc -l <"$HITS" | tr -d ' ')"
if [ "$HITS_COUNT" -lt 1 ]; then
  echo "stub model was never called"
  exit 1
fi

BEFORE="$(node -e 'console.log(JSON.parse(process.argv[1]).before)' "$RESULT")"
AFTER="$(node -e 'console.log(JSON.parse(process.argv[1]).after)' "$RESULT")"
if [ "$AFTER" -le "$BEFORE" ]; then
  echo "FAIL: chain head did not grow ($BEFORE -> $AFTER)"
  exit 1
fi

echo "ok: chain $BEFORE -> $AFTER after one message (model calls: $HITS_COUNT)"
