import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { WebSocket } from "ws";
import { startControlServer, type ControlServer } from "./control.js";
import {
  controlTokenFile,
  controlTokenMatches,
  isControlToken,
  loadOrCreateControlToken,
  presentedControlToken,
} from "./control-credential.js";
import { isAllowedControlHost, isAllowedControlOrigin } from "./control-http.js";
import type { RoanPaths } from "./paths.js";

const home = mkdtempSync(path.join(tmpdir(), "roan-control-auth-"));
after(() => rmSync(home, { recursive: true, force: true }));

function pathsAt(name: string): RoanPaths {
  const dir = path.join(home, name);
  mkdirSync(path.join(dir, "secrets"), { recursive: true });
  return {
    home: dir,
    secrets: path.join(dir, "secrets"),
    workspace: path.join(dir, "workspace"),
    syncedWorkspace: path.join(dir, "synced-workspace"),
    state: path.join(dir, "state"),
    database: path.join(dir, "state", "chain.db"),
    configFile: path.join(dir, "config.json"),
    identityFile: path.join(dir, "secrets", "identity.json"),
  };
}

const TOKEN = "a".repeat(64);

async function server(logs: string[] = []): Promise<ControlServer> {
  return startControlServer({
    port: 0,
    host: "127.0.0.1",
    controlToken: TOKEN,
    webDist: path.join(home, "no-such-dist"),
    store: () => null,
    state: () =>
      ({ onboarding: true, chain: null, node: null, head: 0, peers: [], nodes: [], invite: null }) as never,
    onMessage: () => {},
    onCreate: () => Promise.resolve({ t: "chain", chain: "c", node: "n" } as never),
    onJoin: () => Promise.resolve({ t: "chain", chain: "c", node: "n" } as never),
    log: (message) => logs.push(message),
  });
}

/** Open a socket; resolves with the HTTP status when refused, 101 when in. */
function attempt(url: string, protocols?: string[], headers?: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, protocols, headers === undefined ? undefined : { headers });
    socket.once("open", () => {
      socket.close();
      resolve(101);
    });
    socket.once("error", (error: Error & { message: string }) => {
      const match = /Unexpected server response: (\d+)/.exec(error.message);
      resolve(match === null ? 0 : Number(match[1]));
    });
  });
}

describe("control credential file", () => {
  it("is generated once, kept in secrets/, and reused", async () => {
    const paths = pathsAt("gen");
    const first = await loadOrCreateControlToken(paths);
    assert.ok(isControlToken(first));
    assert.equal(controlTokenFile(paths), path.join(paths.secrets, "control-token"));
    assert.equal(readFileSync(controlTokenFile(paths), "utf8").trim(), first);
    assert.equal(await loadOrCreateControlToken(paths), first);
    if (process.platform !== "win32") {
      assert.equal(statSync(controlTokenFile(paths)).mode & 0o777, 0o600);
    }
  });

  it("a corrupt file is replaced, not fatal and not trusted", async () => {
    const paths = pathsAt("corrupt");
    writeFileSync(controlTokenFile(paths), "not-a-token\n");
    const token = await loadOrCreateControlToken(paths);
    assert.ok(isControlToken(token));
    assert.notEqual(token, "not-a-token");
  });

  it("matching is exact and empty never matches", () => {
    assert.equal(controlTokenMatches(TOKEN, TOKEN), true);
    assert.equal(controlTokenMatches("b".repeat(64), TOKEN), false);
    assert.equal(controlTokenMatches("", TOKEN), false);
    assert.equal(controlTokenMatches(null, TOKEN), false);
    assert.equal(controlTokenMatches(TOKEN, ""), false);
  });

  it("the presented token is read from subprotocol, bearer, or query", () => {
    assert.equal(
      presentedControlToken({ headers: { "sec-websocket-protocol": `roan-control, ${TOKEN}` } }),
      TOKEN,
    );
    assert.equal(presentedControlToken({ headers: { authorization: `Bearer ${TOKEN}` } }), TOKEN);
    assert.equal(presentedControlToken({ headers: {}, url: `/ws?control=${TOKEN}` }), TOKEN);
    assert.equal(presentedControlToken({ headers: {} }), null);
  });
});

describe("control socket auth", () => {
  it("unauthenticated and wrong-token clients are refused, the app is let in", async () => {
    const logs: string[] = [];
    const control = await server(logs);
    try {
      const url = `ws://127.0.0.1:${String(control.port)}/ws`;
      assert.equal(await attempt(url), 401);
      assert.equal(await attempt(url, ["roan-control", "b".repeat(64)]), 401);
      assert.equal(await attempt(url, ["roan-control", TOKEN]), 101);
      assert.equal(await attempt(url, undefined, { authorization: `Bearer ${TOKEN}` }), 101);
      assert.equal(await attempt(`${url}?control=${TOKEN}`), 101);
      // The secret itself never reaches a log line.
      assert.ok(logs.every((line) => !line.includes(TOKEN)));
      assert.ok(logs.some((line) => line.includes("unauthenticated")));
    } finally {
      await control.close();
    }
  });

  it("a website origin is refused even with the token; the app origin is not", async () => {
    const control = await server();
    try {
      const url = `ws://127.0.0.1:${String(control.port)}/ws`;
      assert.equal(
        await attempt(url, ["roan-control", TOKEN], { origin: "https://evil.example" }),
        403,
      );
      assert.equal(
        await attempt(url, ["roan-control", TOKEN], { origin: "http://tauri.localhost" }),
        101,
      );
      assert.equal(
        await attempt(url, ["roan-control", TOKEN], { origin: `http://127.0.0.1:${String(control.port)}` }),
        101,
      );
    } finally {
      await control.close();
    }
  });

  it("origin policy: shell and local pages in, the web out", () => {
    assert.equal(isAllowedControlOrigin(undefined), true);
    assert.equal(isAllowedControlOrigin("tauri://localhost"), true);
    assert.equal(isAllowedControlOrigin("http://100.64.0.2:6769"), true);
    assert.equal(isAllowedControlOrigin("http://roan-pc.tailnet.ts.net:6769"), true);
    assert.equal(isAllowedControlOrigin("https://example.com"), false);
    assert.equal(isAllowedControlOrigin("not a url"), false);
    assert.equal(isAllowedControlOrigin("file://localhost"), false);
    assert.equal(isAllowedControlOrigin("evil://127.0.0.1"), false);
  });

  it("host policy: only names for this device pass (DNS rebinding)", () => {
    assert.equal(isAllowedControlHost("127.0.0.1:6769"), true);
    assert.equal(isAllowedControlHost("localhost:6769"), true);
    assert.equal(isAllowedControlHost("[::1]:6769"), true);
    assert.equal(isAllowedControlHost("100.64.0.2:6769"), true);
    assert.equal(isAllowedControlHost("roan-pc.tailnet.ts.net:6769"), true);
    assert.equal(isAllowedControlHost("evil.example:6769"), false);
    assert.equal(isAllowedControlHost("127.0.0.1.evil.example"), false);
    assert.equal(isAllowedControlHost("user@127.0.0.1"), false);
    assert.equal(isAllowedControlHost(undefined), false);
    assert.equal(isAllowedControlHost(""), false);
  });
});
