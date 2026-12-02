import assert from "node:assert/strict";
import { test } from "node:test";

import { parseBingRss, parseDuckDuckGoLite, parseSearxng, parseWikiOpenSearch } from "../web/parse.js";

const FIXTURE = `<html><body><table>
<tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fports&amp;rut=abc">Ports and <b>address</b>es</a></td></tr>
<tr><td class="result-snippet">All ports, &amp; their &quot;roles&quot;, briefly explained.</td></tr>
<tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fsecond.example%2F&amp;rut=xyz">Second source</a></td></tr>
<tr><td class="result-snippet">Snippets follow.</td></tr>
<tr><td><a class="result-link" href="http://insecure.example">Only http</a></td></tr>
</table></body></html>`;

test("the Bing RSS lane turns items into cited hits", () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Bing: hanze</title>
    <item><title>Hanze University</title><link>https://www.hanze.nl/en</link>
    <description>Applied sciences in the north of the Netherlands &amp; beyond.</description></item>
    <item><title>Hanze University &lt;wiki&gt;</title><link>https://en.wikipedia.org/wiki/Hanze_University</link>
    <description><![CDATA[The <b>Hanze University</b> is an institution.]]></description></item>
    <item><title>Insecure</title><link>http://example.org/x</link><description>no</description></item>
  </channel></rss>`;
  const hits = parseBingRss(xml);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0], {
    title: "Hanze University",
    url: "https://www.hanze.nl/en",
    snippet: "Applied sciences in the north of the Netherlands & beyond.",
  });
  assert.equal(hits[1]?.title, "Hanze University <wiki>");
  assert.equal(hits[1]?.snippet, "The Hanze University is an institution.");
  assert.equal(parseBingRss(xml, 1).length, 1);
  assert.deepEqual(parseBingRss("<html>not a feed</html>"), []);
});

test("the parser turns a lite results page into cited hits", () => {
  const hits = parseDuckDuckGoLite(FIXTURE);
  assert.deepEqual(
    hits.map((hit) => [hit.title, hit.url, hit.snippet]),
    [
      ["Ports and addresses", "https://example.com/ports", "All ports, & their \"roles\", briefly explained."],
      ["Second source", "https://second.example/", "Snippets follow."],
    ],
  );
});

test("non-https results never make it into a citation", () => {
  const hits = parseDuckDuckGoLite(FIXTURE);
  assert.ok(hits.every((hit) => hit.url.startsWith("https://")));
});

test("the limit is honoured", () => {
  const hits = parseDuckDuckGoLite(FIXTURE, 1);
  assert.equal(hits.length, 1);
});

const WIKI_FIXTURE = JSON.stringify([
  "port",
  ["Port (network)", "TCP en UDP", "List of ports"],
  ["A network port is a number.", "TCP and UDP are transport protocols.", "List of known ports."],
  [
    "https://en.wikipedia.org/wiki/Port_(network)",
    "https://en.wikipedia.org/wiki/TCP",
    "https://en.wikipedia.org/wiki/List_of_ports",
  ],
]);

test("the wiki fallback turns an opensearch answer into cited hits", () => {
  const hits = parseWikiOpenSearch(WIKI_FIXTURE);
  assert.deepEqual(hits, [
    {
      title: "Port (network)",
      url: "https://en.wikipedia.org/wiki/Port_(network)",
      snippet: "A network port is a number.",
    },
    { title: "TCP en UDP", url: "https://en.wikipedia.org/wiki/TCP", snippet: "TCP and UDP are transport protocols." },
    {
      title: "List of ports",
      url: "https://en.wikipedia.org/wiki/List_of_ports",
      snippet: "List of known ports.",
    },
  ]);
});

test("malformed or short wiki answers stay empty, never throw", () => {
  assert.deepEqual(parseWikiOpenSearch("not json"), []);
  assert.deepEqual(parseWikiOpenSearch('["port", ["E\u00e9n titel"]]'), []);
  assert.deepEqual(
    parseWikiOpenSearch(
      JSON.stringify(["port", ["X"], ["Y"], ["http://insecure.example/X"]]),
    ),
    [],
  );
});
