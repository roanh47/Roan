#!/usr/bin/env node
/**
 * Documentation coverage gate: the frame references must match the code.
 *
 *   node scripts/check-docs.mjs [--root <dir>]
 *
 * Extracts, from the code and never from a hand-kept list:
 *   - control request kinds (requests.ts onRequest + the frame modules)
 *   - dedicated client -> daemon control frames (control.ts handleMessage)
 *   - daemon -> client push frames (ControlPush + control-protocol replies)
 *   - peer transport frames and chain event types (src/protocol/validate.ts)
 *   - the SDK surface (sdk/client.ts exports and ControlClient methods)
 * and proves each one is named (backticked) in docs/api.md or
 * docs/protocol.md, that the counts those documents state are the counts
 * the code has, and that every relative markdown link in the repo
 * resolves, anchors included. Exit 1 lists every gap.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootArg = process.argv.indexOf("--root");
const ROOT =
  rootArg >= 0 && process.argv[rootArg + 1] !== undefined
    ? resolve(process.argv[rootArg + 1])
    : join(dirname(fileURLToPath(import.meta.url)), "..");

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const problems = [];
const lines = [];

function backticked(text) {
  /* Named anywhere in the document: backticked, in a code sample as
   * `connect(...)`, or in a table. The reverse checks below are the
   * strict half; this half proves no code name is wholly absent. */
  return new Set([...text.matchAll(/[A-Za-z][A-Za-z0-9_]*/g)].map((m) => m[0]));
}

function check(label, codeNames, docText, docName) {
  const documented = backticked(docText);
  const missing = [...codeNames].filter((name) => !documented.has(name)).sort();
  const covered = codeNames.size - missing.length;
  lines.push(`${label}: ${covered}/${codeNames.size} documented in ${docName}`);
  for (const name of missing) problems.push(`${label}: ${name} exists in code but is not documented in ${docName}`);
  return documented;
}

function allMatches(text, pattern) {
  return new Set([...text.matchAll(pattern)].map((m) => m[1]));
}

/* ---- control request kinds ------------------------------------------- */
const requests = read("src/daemon/requests.ts");
const onRequest = requests.slice(requests.indexOf("const onRequest"), requests.indexOf("const onCheckpoint"));
const kinds = allMatches(onRequest, /kind === "([a-z0-9_]+)"/g);
for (const name of allMatches(read("src/daemon/connector-frames.ts"), /case "([a-z0-9_]+)":/g)) kinds.add(name);
for (const file of ["src/daemon/memory-frames.ts", "src/daemon/skill-frames.ts"]) {
  const set = /_FRAME_KINDS[^=]*= new Set\(\[([^\]]*)\]\)/.exec(read(file));
  if (set === null) problems.push(`${file}: no *_FRAME_KINDS set found; extraction is stale`);
  else for (const name of allMatches(set[1], /"([a-z0-9_]+)"/g)) kinds.add(name);
}
const api = read("docs/api.md");
check("control request kinds", kinds, api, "docs/api.md");

/* Documented request kinds must exist: the first backticked token of each
 * table row in section 5, plus the grouped "Area | Kinds" rows, is a kind
 * claim. Field names in later columns are not claims. */
const section5 = api.slice(api.indexOf("## 5."), api.indexOf("## 6."));
for (const line of section5.split("\n")) {
  if (!line.startsWith("| `")) continue;
  const cells = line.split("|").map((cell) => cell.trim());
  const first = /^`([a-z][a-z0-9_]*)`$/.exec(cells[1] ?? "");
  if (first !== null && !kinds.has(first[1])) {
    problems.push(`control request kinds: ${first[1]} is documented in docs/api.md section 5 but no handler answers it`);
  }
}

/* ---- dedicated control frames, both directions ------------------------ */
const control = read("src/daemon/control.ts");
const handleMessage = control.slice(control.indexOf("const handleMessage"));
const inbound = allMatches(handleMessage, /type === "([a-z0-9_]+)"/g);
inbound.delete("string"); // typeof type === "string", not a frame
check("client -> daemon control frames", inbound, api, "docs/api.md");

const pushUnion = control.slice(control.indexOf("export type ControlPush"), control.indexOf("const GREET_PAGE"));
const outbound = allMatches(pushUnion, /t: "([a-z0-9_]+)"/g);
const controlProtocol = read("src/daemon/control-protocol.ts");
for (const iface of ["StateResponse", "ChainResponse", "ControlError"]) {
  const block = new RegExp(`interface ${iface} \\{([^}]*)\\}`).exec(controlProtocol);
  if (block === null) problems.push(`src/daemon/control-protocol.ts: no ${iface}; extraction is stale`);
  else for (const name of allMatches(block[1], /readonly t: "([a-z0-9_]+)"/g)) outbound.add(name);
}
for (const name of allMatches(read("src/daemon/notify.ts"), /t: "([a-z0-9_]+)"/g)) outbound.add(name);
for (const name of ["reply", "new_session", "deep_link"]) {
  if (control.includes(`t: "${name}"`)) outbound.add(name);
}
/* TransportFrame members ride the control socket too; they are counted
 * with the peer frames below, not twice. */
for (const name of ["hello", "events", "append", "tool_req", "tool_res", "device_req"]) outbound.delete(name);
check("daemon -> client control frames", outbound, api, "docs/api.md");

/* ---- peer frames and chain event types -------------------------------- */
const validate = read("src/protocol/validate.ts");
function tableKeys(constName) {
  const table = new RegExp(`const ${constName} = \\{([^}]*)\\}`).exec(validate);
  if (table === null) {
    problems.push(`src/protocol/validate.ts: no ${constName} table found; extraction is stale`);
    return new Set();
  }
  return allMatches(table[1], /^\s+([a-z0-9_]+): true,/gm);
}
const protocol = read("docs/protocol.md");
const peerFrames = tableKeys("FRAME_TYPES");
check("peer transport frames", peerFrames, protocol, "docs/protocol.md");
const eventTypes = tableKeys("EVENT_TYPES");
check("chain event types", eventTypes, protocol, "docs/protocol.md");

/* Reverse: a frame/event named in protocol.md's tables must exist. */
for (const line of protocol.split("\n")) {
  if (!line.startsWith("| `")) continue;
  const firstCell = line.split("|")[1] ?? "";
  for (const name of allMatches(firstCell, /`([a-z][a-z0-9_]*)`/g)) {
    if (!peerFrames.has(name) && !eventTypes.has(name) && !/^(v|chain|seq|id|node|ts|type|data|t)$/.test(name)) {
      problems.push(`peer/event tables: ${name} is documented in docs/protocol.md but does not exist in code`);
    }
  }
}

/* ---- stated counts ----------------------------------------------------- */
function statedCount(text, pattern, actual, label, docName) {
  const match = pattern.exec(text);
  if (match === null) {
    problems.push(`${label}: ${docName} states no count matching ${pattern}; the check cannot verify it`);
  } else if (Number(match[1]) !== actual) {
    problems.push(`${label}: ${docName} says ${match[1]} but the code has ${actual}`);
  }
}
statedCount(api, /\((\d+) request kinds\)/, kinds.size, "control request kinds", "docs/api.md");
statedCount(protocol, /One of the (\d+) event types/, eventTypes.size, "chain event types", "docs/protocol.md");

/* ---- SDK surface -------------------------------------------------------- */
const sdk = read("sdk/client.ts");
const sdkNames = allMatches(sdk, /^export (?:const|interface|type|class|function) ([A-Za-z0-9_]+)/gm);
for (const name of allMatches(sdk, /^ {2}(?:async )?([a-z][A-Za-z0-9]*)\(/gm)) {
  if (name !== "constructor") sdkNames.add(name);
}
check("SDK exports and methods", sdkNames, api + read("sdk/README.md"), "docs/api.md + sdk/README.md");

/* ---- broken links across every markdown file ---------------------------- */
function markdownFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...markdownFiles(path));
    else if (entry.name.endsWith(".md")) out.push(path);
  }
  return out;
}
function slug(heading) {
  return heading.trim().toLowerCase().replace(/[^a-z0-9 _-]/g, "").replace(/ /g, "-");
}
const anchorCache = new Map();
function anchorsOf(file) {
  if (!anchorCache.has(file)) {
    const anchors = new Set();
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const match = /^#{1,6}\s+(.*)$/.exec(line);
      if (match !== null) anchors.add(slug(match[1]));
    }
    anchorCache.set(file, anchors);
  }
  return anchorCache.get(file);
}
let linkCount = 0;
const files = markdownFiles(ROOT);
for (const file of files) {
  let fenced = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) continue;
    for (const match of line.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const link = match[1].replace(/^<|>$/g, "");
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
      linkCount += 1;
      const [pathPart, anchor] = link.split("#", 2);
      const target = pathPart.length === 0 ? file : resolve(dirname(file), decodeURIComponent(pathPart));
      const shown = file.slice(ROOT.length + 1);
      if (!existsSync(target)) {
        problems.push(`links: ${shown} links ${link}, which does not exist`);
      } else if (anchor !== undefined && anchor.length > 0 && statSync(target).isFile() && target.endsWith(".md")) {
        if (!anchorsOf(target).has(anchor)) problems.push(`links: ${shown} links ${link}, which has no matching heading`);
      }
    }
  }
}
lines.push(`markdown links: ${linkCount} relative links in ${files.length} files checked`);

for (const line of lines) console.log(line);
if (problems.length > 0) {
  console.error(`\n${problems.length} documentation gap(s):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log("documentation coverage: ok");
