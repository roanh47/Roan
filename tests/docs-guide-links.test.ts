import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The user guide is only useful if a classmate can follow it: every
 * relative link in docs/guide/ (plus the README and docs index entries
 * that point into it) must resolve to a real file, every #anchor to a
 * real heading, and every guide page must be listed in the guide index.
 * No markdown dependency exists in this repo, so links and headings are
 * read with the subset of markdown the guide actually uses.
 */

function repoRoot(): string {
  const start = dirname(fileURLToPath(import.meta.url));
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "docs", "guide", "README.md"))) return dir;
    if (dirname(dir) === dir) throw new Error(`could not find docs/guide above ${start}`);
  }
}

const ROOT = repoRoot();
const GUIDE_DIR = join(ROOT, "docs", "guide");

/** GitHub's heading slug, for the plain-ASCII headings the guide uses. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .replace(/ /g, "-");
}

function anchorsOf(file: string): Set<string> {
  const anchors = new Set<string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^#{1,6}\s+(.*)$/.exec(line);
    if (match?.[1] !== undefined) anchors.add(slug(match[1]));
  }
  return anchors;
}

/** Inline links `[text](target)`, skipping fenced code blocks. */
function linksOf(file: string): string[] {
  const links: string[] = [];
  let fenced = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) continue;
    for (const match of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      if (match[1] !== undefined) links.push(match[1]);
    }
  }
  return links;
}

function guidePages(): string[] {
  return readdirSync(GUIDE_DIR)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => join(GUIDE_DIR, name));
}

test("every relative link in the guide resolves, anchors included", () => {
  const files = [...guidePages(), join(ROOT, "README.md"), join(ROOT, "docs", "README.md")];
  const anchorCache = new Map<string, Set<string>>();
  for (const file of files) {
    for (const link of linksOf(file)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue; // external URL
      const [pathPart, anchor] = link.split("#", 2) as [string, string | undefined];
      const target = pathPart.length === 0 ? file : resolve(dirname(file), pathPart);
      assert.ok(
        existsSync(target) && statSync(target).isFile(),
        `${file}: link ${link} does not resolve to a file`,
      );
      if (anchor !== undefined && anchor.length > 0) {
        let anchors = anchorCache.get(target);
        if (anchors === undefined) {
          anchors = anchorsOf(target);
          anchorCache.set(target, anchors);
        }
        assert.ok(anchors.has(anchor), `${file}: link ${link} has no matching heading`);
      }
    }
  }
});

test("the guide index lists every guide page, and both READMEs point at it", () => {
  const indexLinks = new Set(linksOf(join(GUIDE_DIR, "README.md")));
  for (const page of guidePages()) {
    const name = page.slice(GUIDE_DIR.length + 1);
    if (name === "README.md") continue;
    assert.ok(indexLinks.has(name), `docs/guide/README.md does not link ${name}`);
  }
  assert.ok(
    linksOf(join(ROOT, "README.md")).includes("docs/guide/README.md"),
    "README.md does not link the user guide",
  );
  assert.ok(
    readFileSync(join(ROOT, "docs", "README.md"), "utf8").includes("`guide/README.md`"),
    "docs/README.md does not register the user guide",
  );
});
