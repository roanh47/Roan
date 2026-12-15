#!/usr/bin/env node
/**
 * Dependency, license and lockfile gate. Plain Node, no install needed,
 * so CI can run it before `npm ci` and fail fast.
 *
 *   node scripts/check-deps.mjs [--root <dir>]
 *
 * What it pins (AGENTS.md: a new dependency is asked about first, and
 * `ws` is the daemon's only runtime dependency):
 *
 *   1. The direct dependency sets are exactly the reviewed ones below.
 *      Adding, removing or renaming a direct dependency — runtime or
 *      dev, root or web — fails until this list is edited in the same
 *      commit, which is where the review happens.
 *   2. Each lockfile is in sync with its package.json (the root entry
 *      carries the same dependency ranges), is lockfileVersion 3, and
 *      every locked package has a version, an `integrity` hash and a
 *      `resolved` URL on registry.npmjs.org. `npm ci` in CI is the
 *      frozen install; this proves the file it freezes from is whole
 *      and points only at the public registry.
 *   3. Every locked package declares a license, and the license
 *      expression is satisfied by the permissive allowlist below (or
 *      the one package-scoped exception under it). Unknown, missing
 *      and copyleft licenses fail: a copyleft surprise arriving
 *      transitively is a decision, not a merge.
 *   4. Install scripts are allowlisted by package name. A new package
 *      that runs code at install time fails until reviewed here.
 *
 * It does not check for known vulnerabilities; that needs the registry
 * advisory database, so CI runs `npm audit` separately (ci.yml).
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The reviewed direct dependencies. Root runtime is `ws` alone — that
 * is the daemon's whole runtime supply chain. Web runtime is React
 * plus the Tauri bridge packages the shell injects.
 */
export const EXPECTED_DEPS = {
  "package.json": {
    dependencies: ["ws"],
    devDependencies: [
      "@tauri-apps/cli",
      "@types/node",
      "@types/ws",
      "esbuild",
      "postject",
      "tsx",
      "typescript",
    ],
  },
  "web/package.json": {
    dependencies: [
      "@tauri-apps/api",
      "@tauri-apps/plugin-process",
      "@tauri-apps/plugin-updater",
      "react",
      "react-dom",
    ],
    devDependencies: [
      "@types/node",
      "@types/react",
      "@types/react-dom",
      "@vitejs/plugin-react",
      "jsdom",
      "typescript",
      "vite",
      "vitest",
    ],
  },
};

/**
 * Permissive licenses this project accepts without a decision.
 * CC-BY-4.0 is here for one dev-only data package (caniuse-lite,
 * browser-support tables; attribution only, nothing shipped links it).
 * Anything else — GPL/LGPL/AGPL/MPL/EPL, "UNLICENSED", a custom
 * SEE LICENSE IN, or a name nobody here recognises — fails.
 */
/**
 * The one scoped exception: Vite 8 hard-depends on lightningcss (its
 * CSS minifier, plus one optional binary package per platform), which
 * is MPL-2.0. It is dev-only build tooling — nothing shipped links or
 * bundles it, and MPL-2.0 is file-level copyleft, so using the tool
 * does not copyleft Roan's own code or the CSS it minifies. The
 * exception is by package name, not by license: MPL-2.0 anywhere else
 * still fails, and lightningcss under any other license still fails.
 */
export function licenseException(name, license) {
  return (
    (name === "lightningcss" || name.startsWith("lightningcss-")) &&
    license === "MPL-2.0"
  );
}

export const ALLOWED_LICENSES = new Set([
  "MIT",
  "Apache-2.0",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BlueOak-1.0.0",
  "CC-BY-4.0",
  "0BSD",
  "Unlicense",
]);

/**
 * Packages allowed to run an install script: esbuild's postinstall
 * selects its platform binary, fsevents is an optional macOS watcher
 * (dev-only, via vite/vitest). Both are dev dependencies.
 */
export const ALLOWED_INSTALL_SCRIPTS = new Set(["esbuild", "fsevents"]);

/**
 * Is an SPDX-ish license expression satisfied by the allowlist?
 * `A OR B` needs one allowed side, `A AND B` needs both, parentheses
 * group, and a trailing `+` (or-later) is judged on its base license.
 * An unparseable or unknown term is not allowed.
 */
export function licenseAllowed(expression) {
  if (typeof expression !== "string" || expression.trim() === "") return false;
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let pos = 0;
  const peek = () => tokens[pos];
  function parseOr() {
    let value = parseAnd();
    while (peek() === "OR") {
      pos += 1;
      value = parseAnd() || value;
    }
    return value;
  }
  function parseAnd() {
    let value = parseTerm();
    while (peek() === "AND") {
      pos += 1;
      value = parseTerm() && value;
    }
    return value;
  }
  function parseTerm() {
    const token = tokens[pos];
    pos += 1;
    if (token === "(") {
      const value = parseOr();
      if (peek() === ")") pos += 1;
      else return false;
      return value;
    }
    if (token === undefined || token === ")" || token === "AND" || token === "OR") {
      return false;
    }
    // "WITH <exception>" qualifies the preceding license; the base
    // license still has to be allowed, the exception name is not one.
    if (peek() === "WITH") pos += 2;
    return ALLOWED_LICENSES.has(token.replace(/\+$/, ""));
  }
  const value = parseOr();
  return value && pos === tokens.length;
}

function sortedKeys(obj) {
  return Object.keys(obj ?? {}).sort();
}

function sameSet(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Problems in one package.json against the reviewed sets. */
export function manifestProblems(where, pkg) {
  const problems = [];
  const expected = EXPECTED_DEPS[where];
  if (expected === undefined) return [`${where}: no reviewed dependency set`];
  for (const field of ["dependencies", "devDependencies"]) {
    const actual = sortedKeys(pkg[field]);
    const want = [...expected[field]].sort();
    if (!sameSet(actual, want)) {
      problems.push(
        `${where} ${field} is [${actual.join(", ")}], reviewed set is ` +
          `[${want.join(", ")}] — a dependency change needs review in ` +
          `scripts/check-deps.mjs (AGENTS.md: ask first)`,
      );
    }
  }
  // Scripts that fetch or publish at install time are supply chain too.
  for (const field of ["preinstall", "install", "postinstall"]) {
    if (pkg.scripts?.[field] !== undefined) {
      problems.push(`${where} defines an install script (${field}); review it here first`);
    }
  }
  return problems;
}

/** Problems in one package-lock.json against its package.json. */
export function lockfileProblems(where, pkg, lock) {
  const problems = [];
  if (lock.lockfileVersion !== 3) {
    problems.push(`${where}: lockfileVersion is ${lock.lockfileVersion}, expected 3`);
  }
  const rootEntry = lock.packages?.[""];
  if (rootEntry === undefined) {
    problems.push(`${where}: no root packages[""] entry`);
    return problems;
  }
  for (const field of ["dependencies", "devDependencies"]) {
    const fromManifest = pkg[field] ?? {};
    const fromLock = rootEntry[field] ?? {};
    if (!sameSet(sortedKeys(fromManifest), sortedKeys(fromLock))) {
      problems.push(
        `${where}: lockfile root ${field} [${sortedKeys(fromLock).join(", ")}] ` +
          `disagrees with package.json [${sortedKeys(fromManifest).join(", ")}] — ` +
          `the lockfile is stale; regenerate it, do not hand-edit`,
      );
      continue;
    }
    for (const name of sortedKeys(fromManifest)) {
      if (fromManifest[name] !== fromLock[name]) {
        problems.push(
          `${where}: ${name} range is ${fromManifest[name]} in package.json ` +
            `but ${fromLock[name]} in the lockfile root`,
        );
      }
    }
  }
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (path === "") continue;
    const name = path.split("node_modules/").pop() ?? path;
    if (!entry.version) problems.push(`${where}: ${path} has no version`);
    if (entry.link === true) {
      problems.push(`${where}: ${path} is a link entry, not a registry package`);
      continue;
    }
    if (!/^sha(1|256|384|512)-/.test(entry.integrity ?? "")) {
      problems.push(`${where}: ${path}@${entry.version ?? "?"} has no integrity hash`);
    }
    if (!/^https:\/\/registry\.npmjs\.org\//.test(entry.resolved ?? "")) {
      problems.push(
        `${where}: ${path}@${entry.version ?? "?"} resolves outside ` +
          `registry.npmjs.org (${entry.resolved ?? "no resolved URL"})`,
      );
    }
    const license = Array.isArray(entry.license) ? entry.license.join(" OR ") : entry.license;
    if (!licenseAllowed(license) && !licenseException(name, license)) {
      problems.push(
        `${where}: ${path}@${entry.version ?? "?"} license ` +
          `${JSON.stringify(license ?? null)} is not on the permissive allowlist`,
      );
    }
    if (entry.hasInstallScript === true && !ALLOWED_INSTALL_SCRIPTS.has(name)) {
      problems.push(
        `${where}: ${path}@${entry.version ?? "?"} runs an install script ` +
          `and is not allowlisted in scripts/check-deps.mjs`,
      );
    }
  }
  return problems;
}

/** License histogram over both lockfiles, for the report line. */
export function licenseSummary(locks) {
  const counts = new Map();
  let packages = 0;
  for (const lock of locks) {
    for (const [path, entry] of Object.entries(lock.packages ?? {})) {
      if (path === "") continue;
      packages += 1;
      const license = Array.isArray(entry.license) ? entry.license.join(" OR ") : entry.license;
      counts.set(license ?? "(none)", (counts.get(license ?? "(none)") ?? 0) + 1);
    }
  }
  const detail = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([license, n]) => `${license} x${n}`)
    .join(", ");
  return { packages, detail };
}

export function checkDeps(root) {
  const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
  const problems = [];
  const locks = [];
  for (const manifest of Object.keys(EXPECTED_DEPS)) {
    const pkg = readJson(manifest);
    const lockPath = manifest.replace("package.json", "package-lock.json");
    const lock = readJson(lockPath);
    locks.push(lock);
    problems.push(...manifestProblems(manifest, pkg));
    problems.push(...lockfileProblems(lockPath, pkg, lock));
  }
  return { problems, summary: licenseSummary(locks) };
}

function main(argv) {
  const rootFlag = argv.indexOf("--root");
  const root = resolve(rootFlag === -1 ? process.cwd() : argv[rootFlag + 1] ?? ".");
  let result;
  try {
    result = checkDeps(root);
  } catch (error) {
    console.error(`check-deps: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  console.log(
    `check-deps: ${result.summary.packages} locked packages, licenses: ${result.summary.detail}`,
  );
  if (result.problems.length > 0) {
    for (const problem of result.problems) console.error(`check-deps: ${problem}`);
    process.exit(1);
  }
  console.log(
    "check-deps: direct dependencies match the reviewed sets (daemon runtime: ws only), " +
      "lockfiles are whole and registry-only, licenses are permissive, install scripts allowlisted",
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
