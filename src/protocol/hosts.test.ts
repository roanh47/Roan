import assert from "node:assert/strict";
import { test } from "node:test";
import { isPrivateHostname } from "./hosts.js";
import { assertSafeUrl } from "../web/http.js";

test("private, tailnet, metadata and local hosts are not public", () => {
  for (const host of [
    "127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "100.64.0.2",
    "100.127.255.255", "169.254.169.254", "0.0.0.0", "224.0.0.1",
    "localhost", "foo.localhost", "printer.local", "metadata.google.internal",
    "::1", "[::1]", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:100.64.0.2",
  ]) {
    assert.equal(isPrivateHostname(host), true, host);
  }
  for (const host of ["example.com", "8.8.8.8", "100.128.0.1", "172.32.0.1", "2606:4700:4700::1111"]) {
    assert.equal(isPrivateHostname(host), false, host);
  }
});

test("web_fetch refuses tailnet and credentialed urls", () => {
  assert.throws(() => assertSafeUrl("https://100.64.0.2:6769/log"), /private/);
  assert.throws(() => assertSafeUrl("https://169.254.169.254/latest/meta-data/"), /private/);
  assert.throws(() => assertSafeUrl("https://user:pass@example.com/"), /credentials/);
  assert.equal(assertSafeUrl("https://example.com/page"), "https://example.com/page");
});
