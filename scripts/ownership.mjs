#!/usr/bin/env node
/**
 * The ownership gate: every tracked file under src/, web/src/ and src-tauri/
 * belongs to exactly one seam, and the map on disk matches the tree.
 *
 *   node scripts/ownership.mjs --check     exit 1 on unassigned/ambiguous paths
 *   node scripts/ownership.mjs --write     regenerate docs/manager/ownership.md
 *
 * The JSON map is the source of truth; the markdown is generated from it. A
 * change to the map is a docs change and goes through the reviewed merge gate
 * like everything else.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAP = join(ROOT, "docs", "manager", "ownership.json");
const OUT = join(ROOT, "docs", "manager", "ownership.md");
const SCOPES = ["src/", "web/src/", "src-tauri/"];

const map = JSON.parse(readFileSync(MAP, "utf8"));
const rules = [];
for (const [seam, body] of Object.entries(map.seams)) {
  for (const path of body.paths) {
    rules.push({ seam, path, length: path.length });
  }
}

function ownerOf(file) {
  let best = null;
  for (const rule of rules) {
    const hit = rule.path.endsWith("/") ? file.startsWith(rule.path) : file === rule.path;
    if (!hit) continue;
    if (best === null || rule.length > best.length) best = rule;
    else if (rule.length === best.length && rule.seam !== best.seam) {
      return { conflict: [best, rule] };
    }
  }
  return best === null ? { none: true } : { seam: best.seam, path: best.path };
}

const tracked = execFileSync("git", ["ls-files", ...SCOPES], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((line) => line.length > 0);

const counts = Object.fromEntries(Object.keys(map.seams).map((seam) => [seam, 0]));
const unassigned = [];
const conflicts = [];
for (const file of tracked) {
  const owner = ownerOf(file);
  if (owner.none) unassigned.push(file);
  else if (owner.conflict) conflicts.push({ file, seams: owner.conflict.map((entry) => entry.seam) });
  else counts[owner.seam] += 1;
}

if (process.argv.includes("--write")) {
  const body = map.seams;
  const rows = Object.entries(body)
    .map(([seam, info]) => `| ${info.title} | \`${info.owner}\` | ${info.charter} | ${counts[seam]} |`)
    .join("\n");
  const contracts = map.contracts.map((c) => `- **${c.from} → ${c.to}**: ${c.text}`).join("\n");
  const shared = map.sharedContracts.map((c) => `- \`${c.path}\` — ${c.owner}: ${c.note}`).join("\n");
  const done = map.definitionOfDone.map((d) => `- **${d.seam}**: ${d.text}`).join("\n");
  const paths = Object.entries(body)
    .map(([seam, info]) => `### ${info.title} — ${info.paths.length} path rules\n\n${info.paths.map((p) => `- \`${p}\``).join("\n")}`)
    .join("\n\n");
  const adjacent = map.adjacent.paths.map((p) => `\`${p}\``).join(", ");
  const md = `# Ownership map

One path, one owner. Three seams, three leads (after the five manager gates).
If two streams need the same file, the file belongs to one seam and the other
asks that owner; it is never edited by both.

- Generated from \`docs/manager/ownership.json\` by \`node scripts/ownership.mjs --write\`;
  the map, the contracts and the definitions of done all come from that file.
- Checked by \`node scripts/ownership.mjs --check\`; it must pass on \`main\`.
- Counted scope: every tracked file under \`src/\`, \`web/src/\` and \`src-tauri/\`.
  \`web/\` outside \`web/src/\` is App-owned by the map but outside that count.

| Seam | Owner | Charter | Files |
|---|---|---|---|
${rows}

## Contracts

${contracts}

Shared contracts (owned by one seam, the other asks before changing the shape):

${shared}

## Definition of done, per seam

${done}

## Path rules

${paths}

Outside the three seams (manager-owned until assigned): ${adjacent}.

`;
  writeFileSync(OUT, md);
  console.log(`wrote ${OUT}`);
}

console.log(`files under scope: ${tracked.length}`);
for (const [seam, count] of Object.entries(counts)) console.log(`  ${seam}: ${count}`);
if (unassigned.length > 0) {
  console.error(`unassigned (${unassigned.length}):`);
  for (const file of unassigned) console.error(`  ${file}`);
}
if (conflicts.length > 0) {
  console.error(`ambiguous (${conflicts.length}):`);
  for (const entry of conflicts) console.error(`  ${entry.file} (${entry.seams.join(" vs ")})`);
}
if (unassigned.length > 0 || conflicts.length > 0) process.exit(1);
console.log("ownership: every path has exactly one seam");
