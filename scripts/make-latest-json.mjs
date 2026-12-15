#!/usr/bin/env node
/**
 * Build the Tauri updater feed (`latest.json`) for one release.
 *
 * The app's updater plugin reads
 * `https://github.com/roanh47/Roan/releases/latest/download/latest.json`
 * (src-tauri/tauri.conf.json) and verifies each bundle against the
 * committed minisign public key. The bundler already signs every
 * updater artifact when `TAURI_SIGNING_PRIVATE_KEY` is present
 * (`createUpdaterArtifacts: true`); what was missing is collecting
 * those `.sig` files and publishing this document next to the
 * installers. That is all this script does — no new signing decision,
 * no new dependency.
 *
 * Usage:
 *   node scripts/make-latest-json.mjs --version 0.1.9 --dir release \
 *     [--repo roanh47/Roan] [--notes "…"] [--out release/latest.json]
 *
 * The updater plugin resolves `{os}-{arch}-{installer}` first and the
 * bare `{os}-{arch}` second, so Linux carries one entry per install
 * format the plugin can install (deb/rpm) and no bare `linux-x86_64`
 * entry; handing a deb install an rpm (or vice versa) would fail its
 * install step.
 *
 * Migration: AppImage is no longer built, so old AppImage installs get
 * no updater entry in this feed (neither the bare `linux-x86_64` nor
 * `linux-x86_64-appimage`) and cannot update in-app. They must manually
 * install the deb, rpm, or pacman package from the GitHub release once;
 * deb/rpm installs then update in-app as before.
 * Formats the plugin cannot install are deliberately absent: the Arch
 * pacman/AUR tarball (a PKGBUILD source archive for makepkg), the
 * Android APK (the system package installer owns it) and the macOS dmg
 * itself (its `.app.tar.gz` is the updater artifact). Those update by
 * downloading the new package from the same GitHub release.
 * A platform whose artifact or `.sig` is absent is omitted with a
 * warning. Zero platforms is an error: publishing an empty feed would
 * tell every install there is nothing, forever.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Tauri platform key -> the release asset that carries its update. */
export function updaterAssets(version) {
  return {
    "windows-x86_64": `Roan-${version}-x64.msi`,
    "windows-x86_64-msi": `Roan-${version}-x64.msi`,
    "darwin-aarch64": `Roan-${version}-arm64.app.tar.gz`,
    "linux-x86_64-deb": `Roan-${version}-x86_64.deb`,
    "linux-x86_64-rpm": `Roan-${version}-x86_64.rpm`,
  };
}

/**
 * The feed document for the artifacts present in `dir`, plus which
 * platforms were skipped and why. Pure given the file reader, so the
 * shape is testable without a release.
 */
export function buildLatestJson({ version, repo, dir, notes, pubDate, readFile, exists }) {
  const read = readFile ?? ((path) => readFileSync(path, "utf8"));
  const present = exists ?? ((path) => existsSync(path));
  const platforms = {};
  const skipped = [];
  for (const [platform, asset] of Object.entries(updaterAssets(version))) {
    const sigPath = join(dir, `${asset}.sig`);
    if (!present(join(dir, asset))) {
      skipped.push(`${platform}: no ${asset} in ${dir}`);
      continue;
    }
    if (!present(sigPath)) {
      skipped.push(`${platform}: no ${asset}.sig in ${dir} (bundler did not sign it)`);
      continue;
    }
    const signature = read(sigPath).trim();
    if (signature.length === 0) {
      skipped.push(`${platform}: ${asset}.sig is empty`);
      continue;
    }
    platforms[platform] = {
      signature,
      url: `https://github.com/${repo}/releases/download/v${version}/${asset}`,
    };
  }
  return {
    feed: {
      version,
      notes: notes ?? `Roan ${version}`,
      pub_date: pubDate ?? new Date().toISOString(),
      platforms,
    },
    skipped,
  };
}

function flag(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      "Usage: node scripts/make-latest-json.mjs --version <version> [--dir <dir>] " +
        "[--repo <owner/repo>] [--notes <text>] [--out <path>]",
    );
    return;
  }
  const version = flag(argv, "--version");
  const dir = flag(argv, "--dir") ?? ".";
  const repo = flag(argv, "--repo") ?? "roanh47/Roan";
  const out = flag(argv, "--out") ?? join(dir, "latest.json");
  if (version === undefined || version.length === 0) {
    console.error("make-latest-json: --version is required");
    process.exit(2);
  }
  const { feed, skipped } = buildLatestJson({
    version,
    repo,
    dir,
    notes: flag(argv, "--notes"),
  });
  for (const reason of skipped) console.error(`make-latest-json: skipped ${reason}`);
  if (Object.keys(feed.platforms).length === 0) {
    console.error("make-latest-json: no signed updater artifact found; refusing to write an empty feed");
    process.exit(1);
  }
  writeFileSync(out, `${JSON.stringify(feed, null, 2)}\n`);
  console.log(
    `make-latest-json: wrote ${out} for ${Object.keys(feed.platforms).join(", ")}`,
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
