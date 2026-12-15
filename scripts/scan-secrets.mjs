#!/usr/bin/env node
/**
 * Secret scanning for the repository itself: the tracked tree and,
 * with --history, every added line in every commit reachable from any
 * ref, plus commit messages. Plain Node, no install needed, so CI
 * runs it before `npm ci`.
 *
 *   node scripts/scan-secrets.mjs [--root <dir>] [--history|--tracked-only]
 *
 * Default is both scans. Findings print file, line, kind and length
 * only — never any part of the matched value, so CI logs stay clean
 * even when the scan works. Exit 1 on any non-allowlisted finding.
 *
 * This is the repo gate, not the product scanner: `src/tools/
 * secrets-scan.ts` answers the same question for a user's workspace
 * at runtime and is compiled TypeScript, so it cannot run before the
 * install this gate protects. The rule shapes mirror it (plus JWT,
 * GitLab and fine-grained GitHub tokens) so the two do not drift in
 * what they consider a key.
 *
 * Allowlist entries are path + kind + reason for pattern definitions,
 * and exact value fingerprints for test fixtures that necessarily
 * contain key-shaped text. A fingerprint entry silences one reviewed
 * fake value in one path; a different key-shaped string there still
 * fails. A real
 * secret in history is not allowlisted and not rewritten here: it is
 * reported, and rotating it is the owner's call.
 *
 * Lockfiles are skipped (generated integrity hashes, no credentials)
 * and binary files are skipped; a key inside a binary or an image is
 * not found, same blind spot as the product scanner.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Values that are obviously not a real credential. */
const PLACEHOLDER_MARKERS = [
  "test", "fake", "stub", "dummy", "example", "sample", "bench",
  "placeholder", "changeme", "change_me", "your-", "your_", "xxx",
  "redacted", "todo", "none", "null", "undefined", "process.env",
  "import.meta", "${", "{{", "<", "*", "secrets.", "env.",
];

export function isPlaceholder(value) {
  const text = value.trim().toLowerCase();
  if (text.length < 8) return true;
  if (/^(.)\1+$/.test(text)) return true;
  // Label-shaped values are frame names, setting keys and UI strings
  // (`type: "control-token"`), not credentials. A real assigned secret
  // that is purely lowercase hyphenated words would slip this filter;
  // the key-shaped rules above still catch provider keys, and this
  // heuristic exists to keep the gate precise enough to stay on.
  if (/^[a-z]+(?:[-_][a-z]+)+$/.test(text)) return true;
  if (/^[a-z]+$/.test(text) && text.length < 24) return true;
  // Dotted identifiers ("settings.token") and env-var names
  // ("SOME_API_KEY") are names of credentials, not credentials.
  if (/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/i.test(value.trim())) return true;
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value.trim())) return true;
  // Paths, file names and URLs assigned to a *token*/*secret* key are
  // locations, not values.
  if (text.includes("/") || text.includes("://")) return true;
  if (/\.(json|ts|tsx|js|mjs|md|txt|db|toml|ya?ml)$/.test(text)) return true;
  return PLACEHOLDER_MARKERS.some((marker) => text.includes(marker));
}

const RULES = [
  { kind: "private-key", re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/ },
  { kind: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}/ },
  { kind: "openai-key", re: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/ },
  { kind: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { kind: "gitlab-token", re: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  { kind: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { kind: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{20,}/ },
  { kind: "aws-access-key-id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  {
    kind: "bearer-token",
    re: /\bauthorization\s*[:=]\s*["']?bearer\s+([A-Za-z0-9._~+/=-]{16,})/i,
    group: 1,
    filter: (value) => !isPlaceholder(value),
  },
  {
    // KEY=value at line start (.env, YAML, TOML, shell, workflow env).
    // Screaming-snake keys only, so ordinary code lines are judged by
    // the quoted rule below and not counted twice.
    kind: "assigned-credential",
    re: /^\s*(?:export\s+)?["']?[A-Z0-9_.-]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CLIENT[_-]?SECRET|PRIVATE[_-]?KEY|ACCESS[_-]?KEY)[A-Z0-9_.-]*["']?\s*[:=]\s*["']?([^"'\s#,;]{8,})/,
    group: 1,
    filter: (value) => !isPlaceholder(value),
  },
  {
    // key: "value" / key = "value" in code and JSON. Quoted only, so
    // `apiKey: config.apiKey` (a reference, not a literal) is ignored.
    kind: "assigned-credential",
    re: /["']?[A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|client[_-]?secret|private[_-]?key|access[_-]?key)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["'`]([^"'`\s]{12,})["'`]/i,
    group: 1,
    filter: (value) => !isPlaceholder(value),
  },
];

/**
 * Reviewed key-shaped text that is not a credential. Path is a regex
 * over the repo-relative path; kinds are the only rules silenced.
 */
export const ALLOWLIST = [
  {
    path: /^scripts\/scan-secrets\.mjs$/,
    kinds: ["assigned-credential", "bearer-token"],
    reason: "this scanner: rule definitions and placeholder markers",
  },
  {
    path: /^tests\/scan-secrets\.test\.ts$/,
    kinds: ["assigned-credential", "bearer-token", "jwt"],
    reason: "scanner tests build fake values by concatenation; assignment shapes are fixtures",
  },
  {
    path: /^src\/tools\/secrets-scan(\.test)?\.ts$/,
    kinds: ["assigned-credential", "bearer-token"],
    reason: "product secrets scanner and its tests: pattern definitions and fixtures",
  },
  {
    path: /^src\/protocol\/redact(\.test)?\.ts$/,
    kinds: ["assigned-credential", "bearer-token"],
    reason: "redaction rules and their tests: pattern definitions and fixtures",
  },
];

/**
 * Exact fixture values, by truncated SHA-256 fingerprint of the value
 * (never the value itself). A different key-shaped string in the same
 * file still fails; only these reviewed fakes pass, in the tracked
 * tree and in history alike. Regenerate by scanning and reviewing
 * each new fingerprint's file and kind before adding it.
 */
export const ALLOWLIST_FINGERPRINTS = [
  // src/protocol/redact.test.ts — redaction fixtures for every rule.
  [/^src\/protocol\/redact\.test\.ts$/, "openai-key", "d67ee745ad52"],
  [/^src\/protocol\/redact\.test\.ts$/, "anthropic-key", "f0d6ac1b6242"],
  [/^src\/protocol\/redact\.test\.ts$/, "openai-key", "de94b40a04fe"],
  [/^src\/protocol\/redact\.test\.ts$/, "github-token", "1db61e13c133"],
  [/^src\/protocol\/redact\.test\.ts$/, "github-token", "9ff035bac7d7"],
  [/^src\/protocol\/redact\.test\.ts$/, "github-token", "4fef2a1bed09"],
  [/^src\/protocol\/redact\.test\.ts$/, "google-api-key", "9b28a0bb0b2f"],
  [/^src\/protocol\/redact\.test\.ts$/, "aws-access-key-id", "1a5d44a2dca1"],
  [/^src\/protocol\/redact\.test\.ts$/, "private-key", "8bcac7908eb9"],
  [/^src\/protocol\/redact\.test\.ts$/, "private-key", "3021d90eb943"],
  [/^src\/protocol\/redact\.test\.ts$/, "private-key", "33ea101ddbe7"],
  [/^src\/protocol\/redact\.test\.ts$/, "jwt", "ca42ada88eb7"],
  // src/tools/secrets-scan.test.ts — product scanner fixtures.
  [/^src\/tools\/secrets-scan\.test\.ts$/, "openai-key", "b4ad9294a88a"],
  [/^src\/tools\/secrets-scan\.test\.ts$/, "github-token", "17c6cc4f41ba"],
  [/^src\/tools\/secrets-scan\.test\.ts$/, "openai-key", "7e5400d08af1"],
  [/^src\/tools\/secrets-scan\.test\.ts$/, "openai-key", "452677067eec"],
  // Audit/crash-report redaction fixture (same fake key, two suites).
  [/^src\/daemon\/(audit-store|crash-report)\.test\.ts$/, "anthropic-key", "afaaab9f65f3"],
  [/^src\/daemon\/(audit-store|crash-report)\.test\.ts$/, "assigned-credential", "afaaab9f65f3"],
  // GitHub connector fixture; secrets.test.ts is its pre-rename path
  // in history, same fake value.
  [/^src\/connectors\/(github|secrets)\.test\.ts$/, "assigned-credential", "09868f16e8b5"],
];

export function isAllowlisted(path, kind, fingerprint) {
  if (ALLOWLIST.some((entry) => entry.path.test(path) && entry.kinds.includes(kind))) {
    return true;
  }
  return ALLOWLIST_FINGERPRINTS.some(
    ([pathRe, entryKind, entryFingerprint]) =>
      entryKind === kind && entryFingerprint === fingerprint && pathRe.test(path),
  );
}

const SKIP_PATHS = new Set([
  "package-lock.json",
  "web/package-lock.json",
  "src-tauri/Cargo.lock",
]);
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Scan one text. Returns findings with no part of the value:
 * { path, line, kind, length, fingerprint } where fingerprint is a
 * truncated hash used only to dedupe the same value across history.
 */
export function scanText(text, path) {
  const findings = [];
  const seen = new Set();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.length > 4096) continue; // minified/generated line, not prose
    for (const rule of RULES) {
      const match = rule.re.exec(line);
      if (match === null) continue;
      const value = match[rule.group ?? 0] ?? "";
      if (rule.filter !== undefined && !rule.filter(value)) continue;
      const fingerprint = createHash("sha256").update(value).digest("hex").slice(0, 12);
      const dedupe = `${i}|${rule.kind}|${fingerprint}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      findings.push({
        path,
        line: i + 1,
        kind: rule.kind,
        length: value.length,
        fingerprint,
        allowlisted: isAllowlisted(path, rule.kind, fingerprint),
      });
    }
  }
  return findings;
}

function git(root, args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
}

export function scanTracked(root) {
  const files = git(root, ["ls-files", "-z"]).split("\0").filter(Boolean);
  const findings = [];
  let scanned = 0;
  let skipped = 0;
  for (const file of files) {
    if (SKIP_PATHS.has(file)) { skipped += 1; continue; }
    const abs = join(root, file);
    let size;
    try {
      size = statSync(abs).size;
    } catch {
      skipped += 1;
      continue;
    }
    if (size > MAX_FILE_BYTES) { skipped += 1; continue; }
    const buffer = readFileSync(abs);
    if (buffer.subarray(0, 8192).includes(0)) { skipped += 1; continue; }
    scanned += 1;
    findings.push(...scanText(buffer.toString("utf8"), file));
  }
  return { findings, scanned, skipped };
}

/**
 * Every added line in history. Streamed: the full patch text is never
 * held whole, and only added lines are scanned, so a value that was
 * committed and later removed still reports (with its earliest
 * commit), while the removal itself does not re-report it.
 */
export async function scanHistory(root) {
  const findings = new Map(); // path|kind|fingerprint -> finding
  let commits = 0;
  const child = spawn("git", [
    "-C", root, "log", "--all", "--no-color", "-U0",
    "--format=%x01%H %cs", "-p", "--",
    ".", ":!package-lock.json", ":!web/package-lock.json", ":!src-tauri/Cargo.lock",
  ], { stdio: ["ignore", "pipe", "inherit"] });
  let commit = "";
  let date = "";
  let path = "";
  let buffer = "";
  const handleLine = (line) => {
    if (line.startsWith("\x01")) {
      const [sha, day] = line.slice(1).split(" ");
      commit = (sha ?? "").slice(0, 12);
      date = day ?? "";
      commits += 1;
      path = "";
      return;
    }
    if (line.startsWith("+++ b/")) {
      path = line.slice(6);
      return;
    }
    if (!line.startsWith("+") || line.startsWith("+++") || path === "") return;
    for (const finding of scanText(line.slice(1), path)) {
      const key = `${path}|${finding.kind}|${finding.fingerprint}`;
      const existing = findings.get(key);
      if (existing === undefined) {
        findings.set(key, { ...finding, line: undefined, commit, date, occurrences: 1 });
      } else {
        existing.occurrences += 1;
        // git log is newest first; keep the earliest sighting.
        if (date < existing.date) { existing.commit = commit; existing.date = date; }
      }
    }
  };
  for await (const chunk of child.stdout) {
    buffer += chunk.toString("utf8");
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      handleLine(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
    }
  }
  if (buffer !== "") handleLine(buffer);
  const code = await new Promise((resolveCode) => child.on("close", resolveCode));
  if (code !== 0) throw new Error(`git log for history scan exited ${code}`);

  // Commit messages are history too.
  const messages = git(root, ["log", "--all", "--format=%x01%H %cs%n%B%x02"]);
  for (const record of messages.split("\x01")) {
    if (record.trim() === "") continue;
    const [header, ...body] = record.split("\n");
    const [sha, day] = (header ?? "").split(" ");
    for (const finding of scanText(body.join("\n"), "(commit message)")) {
      const key = `message|${finding.kind}|${finding.fingerprint}`;
      if (!findings.has(key)) {
        findings.set(key, {
          ...finding, line: undefined,
          commit: (sha ?? "").slice(0, 12), date: day ?? "", occurrences: 1,
        });
      }
    }
  }
  return { findings: [...findings.values()], commits };
}

function report(label, findings) {
  const real = findings.filter((f) => !f.allowlisted);
  const allowed = findings.length - real.length;
  for (const f of real) {
    const where = f.line === undefined
      ? `${f.path} (commit ${f.commit}, ${f.date}, x${f.occurrences})`
      : `${f.path}:${f.line}`;
    console.error(`scan-secrets: ${label}: ${where}: ${f.kind} (length ${f.length}, value not printed)`);
  }
  console.log(
    `scan-secrets: ${label}: ${real.length} finding(s), ${allowed} allowlisted fixture hit(s)`,
  );
  return real.length;
}

async function main(argv) {
  const rootFlag = argv.indexOf("--root");
  const root = resolve(rootFlag === -1 ? process.cwd() : argv[rootFlag + 1] ?? ".");
  const trackedOnly = argv.includes("--tracked-only");
  const historyOnly = argv.includes("--history-only");
  let failures = 0;
  if (!historyOnly) {
    const tracked = scanTracked(root);
    console.log(`scan-secrets: tracked tree: ${tracked.scanned} files scanned, ${tracked.skipped} skipped (lockfile/binary/large)`);
    failures += report("tracked", tracked.findings);
  }
  if (!trackedOnly) {
    const history = await scanHistory(root);
    console.log(`scan-secrets: history: ${history.commits} commits scanned (added lines + messages)`);
    failures += report("history", history.findings);
  }
  if (failures > 0) {
    console.error(
      "scan-secrets: FAIL — if a finding is a real credential, rotate it first; " +
        "history is not rewritten by this script. If it is a fixture, add a " +
        "path+kind+fingerprint allowlist entry in scripts/scan-secrets.mjs.",
    );
    process.exit(1);
  }
  console.log("scan-secrets: clean");
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`scan-secrets: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
