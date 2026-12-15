import assert from "node:assert/strict";
import test from "node:test";

import { decodeJoinCode, encodeJoinCode, type JoinCode } from "./control-protocol.js";

/**
 * A join code is a one-time invite, not the chain's permanent token: it
 * carries an invite id and secret, the routes to a member, and its expiry.
 * Old codes carried the shared token and never expired, so they are refused
 * with the reason instead of being honoured forever.
 */
const code: JoinCode = {
  v: 3,
  chain: "c1",
  inviteId: "inv-1",
  inviteSecret: "s3cret",
  hosts: ["100.64.0.1", "192.168.1.20"],
  port: 7412,
  head: 42,
  expiresAt: 1_900_000_000_000,
};

test("a v3 code round-trips with routes, invite and expiry", () => {
  assert.deepEqual(decodeJoinCode(encodeJoinCode(code)), code);
});

test("a v1 or v2 code is retired, with the reason and the way forward", () => {
  for (const old of [
    { v: 1, chain: "c1", token: "t1", host: "192.168.1.20", port: 7412 },
    { v: 2, chain: "c1", token: "t1", hosts: ["192.168.1.20"], port: 7412 },
  ]) {
    const text = Buffer.from(JSON.stringify(old), "utf8").toString("base64url");
    assert.throws(() => decodeJoinCode(text), /older Roan and no longer works/);
  }
});

test("a code carrying only a listen-all address is refused honestly", () => {
  assert.throws(() => decodeJoinCode(encodeJoinCode({ ...code, hosts: ["0.0.0.0"] })), /no address/);
});

test("a code without any address is refused", () => {
  assert.throws(() => decodeJoinCode(encodeJoinCode({ ...code, hosts: [] })), /no address/);
});

test("a code from an unknown version is refused", () => {
  const future = Buffer.from(JSON.stringify({ v: 9, c: "c1" }), "utf8").toString("base64url");
  assert.throws(() => decodeJoinCode(future), /another version/);
});

test("garbage is not an invite code", () => {
  assert.throws(() => decodeJoinCode("hello there"), /not a Roan invite code/);
});
