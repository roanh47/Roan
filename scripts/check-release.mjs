#!/usr/bin/env node
/**
 * Release-readiness check that runs anywhere Node does — no Rust, no
 * network, no signing key. It proves the things a release silently
 * breaks when they drift:
 *
 *   1. every copy of the version agrees (npm, web, TypeScript, Cargo,
 *      Tauri config, both lockfiles, the release workflow);
 *   2. the Tauri config points at the real web bundle, names icons that
 *      exist, carries the updater endpoint/key, and the desktop config
 *      names the daemon sidecar;
 *   3. the workflows only call scripts that exist, publish exactly the
 *      six installers plus the updater feed, and the dry-run twin
 *      publishes nothing.
 *
 * It does not build anything and does not prove a bundle launches;
 * that is `release-dry.yml` in CI and a real device, in that order.
 *
 *   node scripts/check-release.mjs [--root <dir>]
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SEMVER = /^\d+\.\d+\.\d+$/;

/** The six installer names, as the publish job's allow-list spells them. */
export const INSTALLERS = [
  "Roan-${APP_VERSION}-x64.msi",
  "Roan-${APP_VERSION}-arm64.dmg",
  "Roan-${APP_VERSION}-x86_64.deb",
  "Roan-${APP_VERSION}-x86_64.rpm",
  "Roan-${APP_VERSION}-x86_64-pacman.tar.gz",
  "Roan-${APP_VERSION}-arm64.apk",
];

function json(text, where) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${where} is not valid JSON`);
  }
}

/** First `version = "…"` inside the named TOML table (`[package]`). */
export function tomlTableVersion(text, table) {
  let inside = false;
  for (const line of text.split("\n")) {
    const header = /^\[([^\]]+)\]/.exec(line.trim());
    if (header) inside = header[1] === table;
    else if (inside) {
      const match = /^version\s*=\s*"([^"]+)"/.exec(line.trim());
      if (match) return match[1];
    }
  }
  return undefined;
}

/** The `roan` package's version inside Cargo.lock's [[package]] list. */
export function cargoLockVersion(text) {
  const blocks = text.split(/^\[\[package\]\]$/m);
  for (const block of blocks) {
    if (/^name\s*=\s*"roan"$/m.test(block)) {
      return /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    }
  }
  return undefined;
}

/**
 * Every place the version is written down. `read` is injectable so the
 * list itself is testable; a missing copy is a problem, not a skip.
 */
export function collectVersions(read) {
  const pkg = json(read("package.json"), "package.json");
  const lock = json(read("package-lock.json"), "package-lock.json");
  const web = json(read("web/package.json"), "web/package.json");
  const webLock = json(read("web/package-lock.json"), "web/package-lock.json");
  const conf = json(read("src-tauri/tauri.conf.json"), "src-tauri/tauri.conf.json");
  return [
    { where: "package.json", version: pkg.version },
    { where: "package-lock.json", version: lock.version },
    { where: 'package-lock.json packages[""]', version: lock.packages?.[""]?.version },
    { where: "web/package.json", version: web.version },
    { where: "web/package-lock.json", version: webLock.version },
    { where: 'web/package-lock.json packages[""]', version: webLock.packages?.[""]?.version },
    {
      where: "src/version.ts VERSION",
      version: /export const VERSION = "([^"]+)"/.exec(read("src/version.ts"))?.[1],
    },
    {
      where: "src-tauri/Cargo.toml [package]",
      version: tomlTableVersion(read("src-tauri/Cargo.toml"), "package"),
    },
    {
      where: "src-tauri/Cargo.lock roan",
      version: cargoLockVersion(read("src-tauri/Cargo.lock")),
    },
    { where: "src-tauri/tauri.conf.json", version: conf.version },
    {
      where: ".github/workflows/release.yml APP_VERSION",
      version: /^\s*APP_VERSION:\s*"([^"]+)"/m.exec(
        read(".github/workflows/release.yml"),
      )?.[1],
    },
  ];
}

export function versionProblems(copies) {
  const problems = [];
  for (const copy of copies) {
    if (copy.version === undefined) problems.push(`${copy.where}: no version found`);
    else if (!SEMVER.test(copy.version)) {
      problems.push(`${copy.where}: ${JSON.stringify(copy.version)} is not major.minor.patch`);
    }
  }
  const distinct = [...new Set(copies.map((c) => c.version).filter(Boolean))];
  if (distinct.length > 1) {
    const detail = copies.map((c) => `${c.where}=${c.version ?? "?"}`).join(", ");
    problems.push(`version copies disagree (${distinct.join(" vs ")}): ${detail}`);
  }
  return problems;
}

/** Tauri config shape; `iconExists` is relative to src-tauri/. */
export function tauriProblems(conf, desktopConf, iconExists) {
  const problems = [];
  if (conf.productName !== "Roan") problems.push("tauri.conf.json productName is not Roan");
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(conf.identifier ?? "")) {
    problems.push(`tauri.conf.json identifier ${JSON.stringify(conf.identifier)} is not reverse-domain`);
  }
  if (conf.build?.frontendDist !== "../web/dist") {
    problems.push("tauri.conf.json build.frontendDist must be ../web/dist (the web build output)");
  }
  if (conf.build?.beforeBuildCommand !== "npm --prefix web run build") {
    problems.push("tauri.conf.json build.beforeBuildCommand must build web/ before bundling");
  }
  if (conf.build?.devUrl !== undefined) {
    problems.push("tauri.conf.json build.devUrl is set; production must use frontendDist only");
  }
  if (conf.bundle?.active !== true) problems.push("tauri.conf.json bundle.active is not true");
  const targets = conf.bundle?.targets;
  const wanted = ["msi", "dmg", "app", "deb", "rpm", "pacman"];
  if (!Array.isArray(targets) || wanted.some((t) => !targets.includes(t))) {
    problems.push(`tauri.conf.json bundle.targets must list ${wanted.join(", ")} explicitly`);
  }
  if (Array.isArray(targets) && targets.includes("nsis")) {
    problems.push("tauri.conf.json bundle.targets includes nsis; Windows ships MSI only, no .exe");
  }
  if (Array.isArray(targets) && targets.includes("appimage")) {
    problems.push("tauri.conf.json bundle.targets includes appimage; Linux ships deb/rpm/pacman only, no AppImage");
  }
  if (conf.bundle?.createUpdaterArtifacts !== true) {
    problems.push("tauri.conf.json bundle.createUpdaterArtifacts must be true or latest.json has nothing to sign");
  }
  for (const icon of conf.bundle?.icon ?? []) {
    if (!iconExists(icon)) problems.push(`tauri.conf.json icon ${icon} does not exist under src-tauri/`);
  }
  if ((conf.bundle?.icon ?? []).length === 0) problems.push("tauri.conf.json names no bundle icons");
  const updater = conf.plugins?.updater;
  if (!updater?.pubkey) problems.push("tauri.conf.json plugins.updater.pubkey is missing");
  if (!(updater?.endpoints ?? []).some((e) => e.endsWith("/latest.json"))) {
    problems.push("tauri.conf.json plugins.updater.endpoints must end at the published latest.json");
  }
  if (!(desktopConf.bundle?.externalBin ?? []).includes("binaries/roan-daemon")) {
    problems.push("tauri.desktop.conf.json bundle.externalBin must name binaries/roan-daemon (the sidecar)");
  }
  return problems;
}

/** Workflow text checks; `scriptExists` is relative to the repo root. */
export function workflowProblems({ release, dry, ci }, scriptExists) {
  const problems = [];
  for (const [name, text] of [["release.yml", release], ["release-dry.yml", dry], ["ci.yml", ci]]) {
    for (const match of text.matchAll(/scripts\/[A-Za-z0-9_./-]+/g)) {
      if (!scriptExists(match[0])) problems.push(`${name} calls ${match[0]}, which does not exist`);
    }
  }
  for (const installer of INSTALLERS) {
    if (!release.includes(installer)) {
      problems.push(`release.yml publish allow-list is missing ${installer}`);
    }
  }
  for (const [name, text] of [["release.yml", release], ["release-dry.yml", dry]]) {
    if (!text.includes("--bundles msi")) problems.push(`${name} must build Windows with --bundles msi only`);
    if (/--bundles[^\n]*\bnsis\b/i.test(text)) problems.push(`${name} builds nsis; Windows ships MSI only, no .exe`);
    if (!text.includes("--bundles deb,rpm,pacman")) {
      problems.push(`${name} must build Linux with --bundles deb,rpm,pacman`);
    }
    if (/--bundles[^\n]*\bappimage\b/i.test(text)) {
      problems.push(`${name} builds appimage; Linux ships deb/rpm/pacman only, no AppImage`);
    }
    if (!text.includes("@tauri-apps/cli@^2.13")) {
      problems.push(`${name} must use @tauri-apps/cli@^2.13 or newer (the pacman bundle target)`);
    }
  }
  if (!release.includes("make-latest-json.mjs")) {
    problems.push("release.yml does not generate latest.json; the updater endpoint would 404");
  }
  if (!/tags:\s*\n\s*-\s*"v\*"/.test(release)) problems.push('release.yml must trigger on "v*" tags only');
  if (!dry.includes("workflow_dispatch:")) problems.push("release-dry.yml must be manual (workflow_dispatch)");
  // Dry runs sign the APK with the same pinned key as a release when the
  // Android secrets exist (so it installs over the phone's Roan); desktop
  // bundles stay unsigned and nothing is published.
  if (/secrets\.TAURI/.test(dry)) problems.push("release-dry.yml reads Tauri signing secrets; desktop dry bundles must stay unsigned");
  if (!dry.includes("signing/android-cert-sha256.txt")) problems.push("release-dry.yml must verify the APK cert against signing/android-cert-sha256.txt");
  if (!dry.includes("createUpdaterArtifacts") || !dry.includes("false")) problems.push("release-dry.yml must disable updater artifacts (createUpdaterArtifacts false) so desktop bundles build unsigned");
  if (!dry.includes("android build --apk --debug")) problems.push("release-dry.yml must build the debug-signed test APK (android build --apk --debug)");
  for (const secret of ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"]) {
    if (!release.includes(secret)) problems.push(`release.yml does not require the ${secret} signing secret`);
  }
  if (!release.includes("Require updater signing secrets") || !release.includes("Require Android signing secrets")) {
    problems.push("release.yml must fail loudly when signing secrets are absent (secret guard steps)");
  }
  if (/softprops\/action-gh-release|gh release (create|delete|upload)/.test(dry)) {
    problems.push("release-dry.yml publishes something; a dry run must publish nothing");
  }
  if (!/permissions:\s*\n\s*contents:\s*read/.test(dry)) {
    problems.push("release-dry.yml must hold contents: read only");
  }
  if (!ci.includes("check:release")) problems.push("ci.yml does not run npm run check:release");
  // The hardening gates are pinned here so a workflow edit cannot
  // silently drop one: dependency/license gate, secret scan over
  // tree and history (needs the full-history checkout), npm audit,
  // frozen installs and the perf budgets.
  for (const [needle, what] of [
    ["check:deps", "the dependency and license gate (npm run check:deps)"],
    ["scan:secrets", "the secret scan (npm run scan:secrets)"],
    ["fetch-depth: 0", "a full-history checkout for the secret scan"],
    ["npm audit", "npm audit"],
    ["npm ci", "frozen installs (npm ci)"],
    ["perf:budget", "the performance budgets (npm run perf:budget)"],
  ]) {
    if (!ci.includes(needle)) problems.push(`ci.yml does not run ${what}`);
  }
  return problems;
}

/** The CLI package shape: bin target inside the packed files, built by prepare. */
export function cliPackageProblems(pkg) {
  const problems = [];
  const bin = pkg.bin?.roan;
  if (bin !== "build/cli/cli/roan.js") problems.push(`package.json bin.roan is ${JSON.stringify(bin)}, expected build/cli/cli/roan.js`);
  if (!(pkg.files ?? []).includes("build/cli")) problems.push("package.json files must include build/cli or the packed bin is missing");
  if (!pkg.scripts?.["build:cli"]) problems.push("package.json has no build:cli script");
  if (pkg.scripts?.prepare !== "npm run build:cli") {
    problems.push("package.json prepare must run build:cli so `npm install -g .` and `npm pack` carry a built bin");
  }
  return problems;
}

export function checkRelease(root) {
  const read = (rel) => readFileSync(join(root, rel), "utf8");
  const copies = collectVersions(read);
  const conf = json(read("src-tauri/tauri.conf.json"), "src-tauri/tauri.conf.json");
  const desktopConf = json(read("src-tauri/tauri.desktop.conf.json"), "src-tauri/tauri.desktop.conf.json");
  const problems = [
    ...versionProblems(copies),
    ...tauriProblems(conf, desktopConf, (icon) => existsSync(join(root, "src-tauri", icon))),
    ...workflowProblems(
      {
        release: read(".github/workflows/release.yml"),
        dry: read(".github/workflows/release-dry.yml"),
        ci: read(".github/workflows/ci.yml"),
      },
      (script) => existsSync(join(root, script)),
    ),
    ...cliPackageProblems(json(read("package.json"), "package.json")),
  ];
  return { version: copies[0]?.version, copies, problems };
}

function main(argv) {
  const rootFlag = argv.indexOf("--root");
  const root = resolve(rootFlag === -1 ? process.cwd() : argv[rootFlag + 1] ?? ".");
  let result;
  try {
    result = checkRelease(root);
  } catch (error) {
    console.error(`check-release: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  for (const copy of result.copies) console.log(`  ${copy.where}: ${copy.version ?? "(missing)"}`);
  if (result.problems.length > 0) {
    for (const problem of result.problems) console.error(`check-release: ${problem}`);
    process.exit(1);
  }
  console.log(`check-release: all ${result.copies.length} version copies agree at ${result.version}; Tauri config, workflows and CLI package shape are consistent`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
