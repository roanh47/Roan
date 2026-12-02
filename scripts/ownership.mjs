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
  const paths = Object.entries(body)
    .map(([seam, info]) => `### ${info.title} — ${info.paths.length} path rules\n\n${info.paths.map((p) => `- \`${p}\``).join("\n")}`)
    .join("\n\n");
  const md = `# Ownership map\n\nOne path, one owner. Three seams, three leads (after the five manager gates).\nIf two streams need the same file, the file belongs to one seam and the other\nasks that owner; it is never edited by both.\n\n- Generated from \`docs/manager/ownership.json\` by \`node scripts/ownership.mjs --write\`.\n- Checked by \`node scripts/ownership.mjs --check\`; it must pass on \`main\`.\n- Scope: every tracked file under \`src/\`, \`web/src/\` and \`src-tauri/\`.\n\n| Seam | Owner | Charter | Files |\n|---|---|---|---|\n${rows}\n\n## Contracts\n\n- **Core → Tools**: the event chain (append, read, order), the control frames,\n  identity, env snapshots, peer/transport links. Tools never writes the chain\n  outside the append API and never opens its own socket.\n- **Tools → Core**: the agent event stream and tool results; a turn's appends\n  go through the turn store so one writer per turn stays true.\n- **Core → App**: \`state\`, \`append\`, \`stream\`, \`queue\`, \`ask_user\`,\n  \`jobs_finished\` frames; files/backups under \`~/.Roan\`.\n- **App → Core**: control requests (\`send\`, \`stop\`, \`approve\`, \`select_session\`,\n  \`settings_*\`, \`sync_*\`, …) and the peer/invite screens.\n- **Tools → App**: the text of tool cards, diffs, charts and approvals; the app\n  renders what the daemon pushed, it never re-derives the chain.\n- **App → Tools**: nothing directly; UI actions are control frames that the\n  daemon turns into tool/agent behaviour.\n- Shared contracts: \`src/types.ts\` (agent/tool), \`src/daemon/control-protocol.ts\`\n  (daemon/app), \`src/chain/store.ts\` (events). Owned by one seam above; the other\n  asks before changing the shape.\n\n## Definition of done, per seam\n\n- **Core**: the integration suite green (\`tests/integration/*\`), the chain/order\n  and chaos tests green, a device proof for anything that changes sync or the\n  Android service, and \`docs/chain.md\`/\`docs/protocol.md\` updated in the same\n  merge.\n- **Tools**: typecheck, unit and turn-level tests green (a real runner turn with\n  the stub model for every tool route), \`tests/integration/two-daemons.test.ts\`\n  when a tool is addressed, docs/providers/tools docs updated.\n- **App**: typecheck, web tests and web build green, a screenshot from the\n  emulator for layout/shell changes, the published-APK check when the shell\n  changes, and \`docs/app/*\` updated.\n- **Every seam**: main stays green, the reviewed-merge gate is obeyed, no\n  unproven row is marked PROVEN in \`docs/manager/truth.md\`.\n\n## Path rules\n\n${paths}\n\nOutside the three seams (manager-owned until assigned): ${map.adjacent.paths.map((p) => `\`${p}\``).join(", ")}.\n`;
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
