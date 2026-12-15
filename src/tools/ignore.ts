import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * `.gitignore` support for the discovery tools (glob, grep, tree).
 *
 * Only the rules that matter for walking a tree are implemented, following
 * git's own semantics: blank lines and `#` comments are skipped, `!`
 * re-includes, a trailing `/` matches directories only, a pattern with a
 * slash in it is anchored to the folder holding the `.gitignore`, a pattern
 * without one matches at any depth below that folder, `*` and `?` stay
 * within one path segment, `**` crosses segments, and the last matching
 * pattern wins — with a deeper `.gitignore` overruling a shallower one.
 *
 * Two deliberate limits, both shared with git itself: a file inside an
 * excluded directory cannot be re-included (the walk prunes the directory),
 * and neither `.git/info/exclude` nor a global gitignore is read. Explicit
 * paths are never judged here: reading a named file stays possible, only
 * discovery hides ignored entries.
 */

interface IgnoreRule {
  /** Folder the rule is relative to, as a `/`-separated path from the root ("" = root). */
  readonly base: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly regex: RegExp;
}

export interface Gitignore {
  /** True when `relPath` (from the root, `/`-separated) is ignored. */
  isIgnored(relPath: string, isDirectory: boolean): boolean;
  /** How many rules were loaded; 0 means no `.gitignore` was found. */
  readonly ruleCount: number;
}

const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git"]);

/** One pattern segment to regex source; `*`/`?` never cross a `/`. */
function segmentSource(segment: string): string {
  let source = "";
  for (let i = 0; i < segment.length; i += 1) {
    const char = segment[i] ?? "";
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "[") {
      // A character class, copied through; an unterminated `[` is literal.
      const close = segment.indexOf("]", i + 1);
      if (close === -1) {
        source += "\\[";
      } else {
        const inner = segment.slice(i + 1, close).replace(/^!/, "^");
        source += `[${inner.replace(/\\/g, "\\\\")}]`;
        i = close;
      }
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return source;
}

/** A whole anchored pattern (segments joined by `/`) to a regex over paths. */
function patternRegex(pattern: string): RegExp {
  const segments = pattern.split("/").filter((segment) => segment.length > 0);
  let source = "^";
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i] ?? "";
    const last = i === segments.length - 1;
    if (segment === "**") {
      if (last) source += i === 0 ? ".*" : "(?:/.*)?";
      else if (i === 0) source += "(?:[^/]+/)*";
      else source += "(?:/[^/]+)*";
      continue;
    }
    // After a leading `**/` the slash is already in the group; after a
    // middle `/**/` the next segment still needs its own slash.
    if (i > 0 && !(i === 1 && segments[0] === "**")) source += "/";
    source += segmentSource(segment);
  }
  return new RegExp(`${source}$`);
}

function parseRules(base: string, content: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.replace(/\s+$/, "");
    if (line.trim() === "" || line.startsWith("#")) continue;
    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith("\\!") || line.startsWith("\\#")) {
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    if (line === "") continue;
    // A slash anywhere but at the end anchors the pattern to `base`;
    // without one it matches the basename at any depth below `base`.
    const anchored = line.includes("/");
    const pattern = line.replace(/^\//, "");
    if (pattern === "") continue;
    const regex = anchored ? patternRegex(pattern) : patternRegex(`**/${pattern}`);
    rules.push({ base, negated, dirOnly, regex });
  }
  return rules;
}

function matcher(rules: readonly IgnoreRule[]): Gitignore {
  return {
    ruleCount: rules.length,
    isIgnored(relPath: string, isDirectory: boolean): boolean {
      const clean = relPath.replace(/^\.\//, "").replace(/\/$/, "");
      if (clean === "" || clean === ".") return false;
      let ignored = false;
      for (const rule of rules) {
        let rest = clean;
        if (rule.base !== "") {
          if (clean === rule.base) continue;
          if (!clean.startsWith(`${rule.base}/`)) continue;
          rest = clean.slice(rule.base.length + 1);
        }
        if (rule.dirOnly && !isDirectory) {
          // A directory rule also covers everything under that directory.
          const parts = rest.split("/");
          let covered = false;
          for (let i = 1; i < parts.length; i += 1) {
            if (rule.regex.test(parts.slice(0, i).join("/"))) covered = true;
          }
          if (covered) ignored = !rule.negated;
          continue;
        }
        if (rule.regex.test(rest)) ignored = !rule.negated;
        // Ignoring a directory ignores its contents, even when the walk
        // asks about a file below it directly.
        else if (!isDirectory) {
          const parts = rest.split("/");
          for (let i = 1; i < parts.length; i += 1) {
            if (rule.regex.test(parts.slice(0, i).join("/"))) ignored = !rule.negated;
          }
        }
      }
      return ignored;
    },
  };
}

/**
 * Loads every `.gitignore` under `root`, shallow rules first so deeper files
 * win. Directories the rules so far exclude are not descended into, which
 * matches git: nothing under an excluded directory can be re-included.
 * A missing or unreadable root simply yields no rules.
 */
export async function loadGitignore(root: string): Promise<Gitignore> {
  const rules: IgnoreRule[] = [];
  async function walk(dir: string, base: string): Promise<void> {
    try {
      const content = await fs.readFile(path.join(dir, ".gitignore"), "utf8");
      rules.push(...parseRules(base, content));
    } catch {
      // No .gitignore here; that is the common case, not an error.
    }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const soFar = matcher(rules);
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const rel = base === "" ? entry.name : `${base}/${entry.name}`;
      if (soFar.isIgnored(rel, true)) continue;
      await walk(path.join(dir, entry.name), rel);
    }
  }
  await walk(path.resolve(root), "");
  return matcher(rules);
}
