#!/usr/bin/env node
/**
 * Prints what exists, what is tested and what is proven to stdout. The curated
 * truth list is `docs/manager/truth.md`; this script no longer writes a file.
 * derived from the tree instead of from memory. Markdown, because that reads on
 * a phone; no generated file the owner has to open a browser for.
 *
 * Run it with `npm run status` after a change. The header says it is generated,
 * so nobody edits it by hand and watches it drift.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);

const run = (command, args) => {
  try {
    return execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

/** Every file under a directory, skipping the ones that are not ours. */
function walk(dir, skip = ["node_modules", "dist", ".git", "target", "build"]) {
  const found = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (skip.includes(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else found.push(full);
    }
  }
  return found;
}

const relative = (file) => path.relative(root, file);

// ---------------------------------------------------------------- the tree
const sourceFiles = walk(path.join(root, "src")).filter((f) => f.endsWith(".ts"));
const sourceTests = sourceFiles.filter((f) => f.endsWith(".test.ts"));
const webFiles = walk(path.join(root, "web/src")).filter((f) => /\.(tsx?|css)$/.test(f));
const webTests = webFiles.filter((f) => /\.test\.tsx?$/.test(f));

const panels = webFiles
  .filter((f) => f.includes(`${path.sep}panels${path.sep}`) && f.endsWith("Panel.tsx"))
  .map((f) => path.basename(f, ".tsx"))
  .sort();
const panelsWithoutTest = panels.filter(
  (name) => !webFiles.some((f) => f.endsWith(`${name}.test.tsx`)),
);

const lines = (files) =>
  files.reduce((total, file) => total + readFileSync(file, "utf8").split("\n").length, 0);

/** One row per area of `src/`. */
const areas = readdirSync(path.join(root, "src"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const dir = path.join(root, "src", entry.name);
    const files = sourceFiles.filter((f) => f.startsWith(dir + path.sep));
    const tests = files.filter((f) => f.endsWith(".test.ts"));
    return {
      name: entry.name,
      files: files.length - tests.length,
      tests: tests.length,
      lines: lines(files),
    };
  })
  .sort((a, b) => b.files - a.files);

// ------------------------------------------------------------------ TODO.md
const todoPath = path.join(root, "TODO.md");
const todo = existsSync(todoPath) ? readFileSync(todoPath, "utf8") : "";
const sections = [];
let current = { title: "unsorted", open: [], done: [] };
for (const line of todo.split("\n")) {
  const heading = /^##\s+(.*)$/.exec(line);
  if (heading !== null) {
    sections.push(current);
    current = { title: heading[1].trim(), open: [], done: [] };
    continue;
  }
  const item = /^- \[( |x)\]\s+(.*)$/.exec(line);
  if (item !== null) {
    // A TODO item wraps over several indented lines; the status page has to show
    // the whole sentence, not the first line of it.
    const entry = { text: item[2], done: item[1] === "x" };
    (item[1] === "x" ? current.done : current.open).push(entry);
    continue;
  }
  if (/^\s{2,}\S/.test(line)) {
    const list = current.open.length > 0 ? current.open : current.done;
    const last = list[list.length - 1];
    if (last !== undefined) last.text = `${last.text} ${line.trim()}`.replace(/\s+/g, " ");
  }
}
sections.push(current);
const todoSections = sections.filter((s) => s.open.length + s.done.length > 0);
const allOpen = todoSections.flatMap((s) => s.open.map((item) => ({ section: s.title, item: item.text })));
const allDone = todoSections.reduce((n, s) => n + s.done.length, 0);

// ------------------------------------------------------------------- proven
const tags = run("git", ["tag", "--list", "v*", "--sort=-v:refname"]).split("\n").filter(Boolean);
const latestTag = tags[0] ?? "";
const tagDate = latestTag
  ? run("git", ["log", "-1", "--format=%cd", "--date=format:%Y-%m-%d %H:%M", latestTag])
  : "";
const assets = latestTag
  ? run("gh", ["release", "view", latestTag, "--json", "assets", "--jq", ".assets[].name"])
      .split("\n")
      .filter(Boolean)
  : [];

const head = run("git", ["log", "-1", "--format=%h %s"]);
const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
const dirty = run("git", ["status", "--porcelain"]).split("\n").filter(Boolean).length;
const generated = new Date().toISOString().replace("T", " ").slice(0, 16);

const escape = (text) =>
  text.replace(/[&<>"]/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] ?? character,
  );

const bar = (done, total) => {
  const share = total === 0 ? 0 : Math.round((done / total) * 100);
  return `<div class="bar"><span style="width:${share}%"></span></div><small>${done}/${total}</small>`;
};

const markdown = `# Where Roan stands

Generated from \`${head}\` on \`${branch}\`${dirty > 0 ? ` (${dirty} uncommitted)` : ""} on ${generated}.

Generated facts, printed (not written): the curated status list is
\`docs/manager/truth.md\`. This reads the tree, git and the latest release, so it
cannot drift from the code the way a hand-kept list does.

## Proven

- Release: ${latestTag ? `\`${latestTag}\` (${tagDate})` : "no tag yet"}
- Artifacts: ${assets.length > 0 ? assets.map((a) => `\`${a}\``).join(", ") : "none found"}

## Size

- Source files: ${sourceFiles.length} (${sourceTests.length} of them tests)
- Web screens: ${panels.length} (${webTests.length} web test files)
- Open items: ${allOpen.length} open, ${allDone} done (TODO.md is a pointer; the list is docs/manager/truth.md)

## Code by area

${areas
  .slice(0, 16)
  .map((a) => `- **${a.name}** — ${a.files} files, ${a.tests} tests, ${a.lines} lines`)
  .join("\n")}

## Screens

${panels.map((name) => `- \`${name}\` — ${panelsWithoutTest.includes(name) ? "no test" : "tested"}`).join("\n")}

## Open work, by section

${todoSections
  .map((s) => {
    const total = s.done.length + s.open.length;
    const stale = s.title.includes("0.0.") && !s.title.includes("0.1.0");
    return `- **${s.title}** — ${s.done.length}/${total} done${stale ? " (older version)" : ""}`;
  })
  .join("\n")}

## Next ten open items

${allOpen
  .slice(0, 10)
  .map((e, i) => `${i + 1}. ${e.item} — _${e.section}_`)
  .join("\n")}
`;

process.stdout.write(markdown);
console.log(
  `${sourceFiles.length} source files, ${sourceTests.length} tests, ` +
    `${panels.length} screens, ${allOpen.length} open items, tag ${latestTag || "none"}`,
);
