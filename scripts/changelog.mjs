#!/usr/bin/env node
/**
 * Generate CHANGELOG.md from commit subjects in a git range.
 *
 * Subjects are copied verbatim — the changelog never invents a claim a
 * commit did not make — and sorted into sections by a small, documented
 * verb heuristic (see `categorize`). Merge commits are excluded: the
 * commits they merged are the entries. Regenerate before a release so
 * the range covers everything since the last tag:
 *
 *   node scripts/changelog.mjs --from v0.1.9 --to HEAD \
 *     --title "Unreleased" --out CHANGELOG.md
 *
 * Without --from, the newest tag reachable from --to is the start.
 * Without --out, the document goes to stdout.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SECTIONS = [
  "Added",
  "Changed",
  "Fixed and hardened",
  "Removed",
  "Documentation",
  "Tests",
];

/**
 * Section for one commit subject. Order matters: a docs or test commit
 * about a security fix is still a docs/test entry, and a deletion is a
 * removal whatever it deleted.
 */
export function categorize(subject) {
  if (/^(Docs:|README:|Document |Truth ledger|Ledger:|Record |Ownership:)/.test(subject)) {
    return "Documentation";
  }
  if (/^Walk |walking test|walking harness/.test(subject)) return "Tests";
  if (/^Delete /.test(subject)) return "Removed";
  if (
    /^(Security:|Harden |Enforce |Require |Fix |Honour Retry|Corrupted|Offline )/.test(subject) ||
    /\b(SSRF|scrub|credential|DNS-rebinding)\b/.test(subject)
  ) {
    return "Fixed and hardened";
  }
  if (/^(Add |Wire |Mount |Register |Publish |Installable |Surface |Launch |Draw |Introduce )/.test(subject)) {
    return "Added";
  }
  return "Changed";
}

/** The changelog document for already-collected commits, oldest first. */
export function formatChangelog({ title, from, to, commits }) {
  const lines = [
    "# Changelog",
    "",
    `## ${title}`,
    "",
    `Generated from ${commits.length} non-merge commit(s) in \`${from}..${to}\` by`,
    "`scripts/changelog.mjs`; subjects are verbatim. Regenerate before a",
    "release — do not hand-edit entries.",
    "",
  ];
  for (const section of SECTIONS) {
    const entries = commits.filter((commit) => categorize(commit.subject) === section);
    if (entries.length === 0) continue;
    lines.push(`### ${section}`, "");
    for (const entry of entries) lines.push(`- ${entry.subject} (${entry.hash})`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function flag(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      "Usage: node scripts/changelog.mjs [--from <ref>] [--to <ref>] " +
        "[--title <title>] [--out <path>]",
    );
    return;
  }
  const to = flag(argv, "--to") ?? "HEAD";
  let from = flag(argv, "--from");
  if (from === undefined) {
    try {
      from = git(["describe", "--tags", "--abbrev=0", to]);
    } catch {
      console.error("changelog: no tag reachable from --to; pass --from <ref>");
      process.exit(2);
    }
  }
  const title = flag(argv, "--title") ?? "Unreleased";
  const out = flag(argv, "--out");
  let raw;
  try {
    git(["rev-parse", "--verify", `${from}^{commit}`]);
    git(["rev-parse", "--verify", `${to}^{commit}`]);
    raw = git([
      "log",
      "--no-merges",
      "--reverse",
      "--date=short",
      "--format=%h%x09%ad%x09%s",
      `${from}..${to}`,
    ]);
  } catch (error) {
    console.error(`changelog: cannot read ${from}..${to}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const commits = (raw === "" ? [] : raw.split("\n")).map((line) => {
    const [hash, date, ...rest] = line.split("\t");
    return { hash, date, subject: rest.join("\t") };
  });
  const document = formatChangelog({ title, from, to, commits });
  if (out === undefined) process.stdout.write(document);
  else {
    writeFileSync(out, document);
    console.log(`changelog: wrote ${out} (${commits.length} commits, ${from}..${to})`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
