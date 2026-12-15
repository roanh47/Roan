/**
 * The disk half of skill import/export. Export reads a skill directory
 * (SKILL.md plus text support files; binary files are reported, not
 * mangled into the bundle). Import writes a validated bundle skill under
 * `<home>/skills/<name>/`, support files at mode 0644 — never executable,
 * whatever the bundle claims — and refuses to follow a symlinked skill
 * directory out of the home.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "../context/frontmatter.js";
import type { SkillSummary } from "../context/skills.js";
import { bundlePathProblem, type BundleFile, type BundleSkill } from "./bundle.js";
import { renderSkillFile } from "./parse.js";

export interface ExportedSkill {
  readonly skill: BundleSkill;
  /** Support files left out because they are not text. */
  readonly skipped: readonly string[];
}

async function readSupportFiles(skill: SkillSummary): Promise<{ files: BundleFile[]; skipped: string[] }> {
  const files: BundleFile[] = [];
  const skipped: string[] = [];
  for (const relative of skill.files) {
    if (bundlePathProblem(relative) !== null) {
      skipped.push(relative);
      continue;
    }
    const raw = await fs.readFile(path.join(skill.dir, relative));
    const content = raw.toString("utf8");
    // A NUL or a replacement character means this was never text.
    if (content.includes("\0") || content.includes("�")) {
      skipped.push(relative);
      continue;
    }
    files.push({ path: relative, content });
  }
  return { files, skipped };
}

/** One installed skill as a bundle entry. */
export async function exportSkill(skill: SkillSummary): Promise<ExportedSkill> {
  const raw = await fs.readFile(path.join(skill.dir, "SKILL.md"), "utf8");
  const parsed = parseFrontmatter(raw);
  const { files, skipped } = await readSupportFiles(skill);
  return {
    skill: {
      name: skill.name,
      description: skill.description,
      body: parsed.body.trim(),
      files,
    },
    skipped,
  };
}

/**
 * Write one validated bundle skill. `replace` removes the existing skill
 * directory first (the owner confirmed the collision); without it an
 * existing directory is an error, never a silent overwrite. A symlinked
 * target directory is refused outright.
 */
export async function installBundleSkill(
  home: string,
  skill: BundleSkill,
  replace: boolean,
): Promise<string> {
  const root = path.join(home, "skills");
  const dir = path.join(root, skill.name);
  const existing = await fs.lstat(dir).catch(() => null);
  if (existing !== null) {
    if (existing.isSymbolicLink()) throw new Error(`skill "${skill.name}" is a symlink; refusing to write through it`);
    if (!replace) throw new Error(`skill "${skill.name}" already exists`);
    await fs.rm(dir, { recursive: true, force: true });
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "SKILL.md"), renderSkillFile(skill), { encoding: "utf8", mode: 0o644 });
  for (const file of skill.files) {
    const problem = bundlePathProblem(file.path);
    if (problem !== null) throw new Error(problem);
    const target = path.join(dir, ...file.path.split("/"));
    // Defence in depth behind bundlePathProblem: the resolved target must
    // stay inside this skill's directory.
    if (!target.startsWith(dir + path.sep)) throw new Error(`support file "${file.path}" escapes the skill directory`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.content, { encoding: "utf8", mode: 0o644 });
    await fs.chmod(target, 0o644);
  }
  return dir;
}
