import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_MCP_APP_HTML_CHARS, appHtmlOf, appRefOf } from "./apps.js";

test("appRefOf reads both _meta spellings and only ui:// URIs", () => {
  assert.deepEqual(
    appRefOf({ name: "show", title: "Show it", _meta: { ui: { resourceUri: "ui://show/app.html" } } }),
    { resourceUri: "ui://show/app.html", title: "Show it" },
  );
  assert.deepEqual(
    appRefOf({ name: "show", _meta: { "ui/resourceUri": "ui://show/app.html" } }),
    { resourceUri: "ui://show/app.html", title: "show" },
  );
  // A web page is not an app resource, whatever the server claims.
  assert.equal(appRefOf({ name: "x", _meta: { ui: { resourceUri: "https://example.com/app" } } }), null);
  assert.equal(appRefOf({ name: "x" }), null);
  assert.equal(appRefOf({ name: "x", _meta: "nope" }), null);
});

test("appHtmlOf accepts capped HTML and refuses everything else", () => {
  const uri = "ui://show/app.html";
  assert.equal(
    appHtmlOf({ contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: "<p>hi</p>" }] }, uri),
    "<p>hi</p>",
  );
  assert.equal(
    appHtmlOf(
      { contents: [{ uri, mimeType: "text/html", blob: Buffer.from("<p>blob</p>").toString("base64") }] },
      uri,
    ),
    "<p>blob</p>",
  );
  assert.equal(appHtmlOf({ contents: [{ uri: "ui://other", text: "<p>x</p>" }] }, uri), null);
  assert.equal(appHtmlOf({ contents: [{ uri, mimeType: "application/json", text: "{}" }] }, uri), null);
  assert.equal(appHtmlOf({ contents: [{ uri, text: "" }] }, uri), null);
  assert.equal(
    appHtmlOf({ contents: [{ uri, text: "x".repeat(MAX_MCP_APP_HTML_CHARS + 1) }] }, uri),
    null,
    "over the cap, the app does not ride the chain",
  );
  assert.equal(appHtmlOf({}, uri), null);
  assert.equal(appHtmlOf("nope", uri), null);
});
