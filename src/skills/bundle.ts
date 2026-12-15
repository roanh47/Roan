/**
 * Skill import/export: a portable bundle, validated like untrusted input.
 *
 * Export is one JSON file (`roan-skill-bundle`, version 1) holding each
 * skill's name, description, body and text support files. Import accepts
 * that bundle or a single `SKILL.md` with frontmatter. Nothing imported is
 * executable: support files are written without an execute bit, a bundled
 * `hooks.json` stays inside the skill directory where no hook loader reads
 * it (the real one is `~/.Roan/hooks.json`, gated by the hooks trust
 * screen), and any script or hook file is flagged in the import plan so
 * the owner explicitly accepts it before anything is written.
 *
 * Validation is strict where the old proposal parser was forgiving: names
 * must already be slugs (no silent rename), frontmatter must name the
 * skill, sizes are capped, and a support-file path may not escape the
 * skill directory — no absolute paths, no `..`, no backslashes, no NUL.
 */

import { parseFrontmatter } from "../context/frontmatter.js";
import { MAX_BODY_CHARS, MAX_DESCRIPTION_CHARS, normaliseSkillName, type SkillDraft } from "./parse.js";

export const SKILL_BUNDLE_FORMAT = "roan-skill-bundle" as const;
export const SKILL_BUNDLE_VERSION = 1 as const;

/** Whole-bundle cap; a bundle is skills, not an archive of a home directory. */
export const MAX_BUNDLE_CHARS = 512_000;
export const MAX_BUNDLE_SKILLS = 50;
export const MAX_SKILL_FILES = 20;
export const MAX_FILE_CHARS = 64_000;
export const MAX_SKILL_TOTAL_CHARS = 256_000;

export interface BundleFile {
  /** Relative POSIX path inside the skill directory. */
  readonly path: string;
  readonly content: string;
}

export interface BundleSkill extends SkillDraft {
  readonly files: readonly BundleFile[];
}

export interface SkillBundle {
  readonly format: typeof SKILL_BUNDLE_FORMAT;
  readonly version: typeof SKILL_BUNDLE_VERSION;
  readonly exportedAt: string;
  readonly skills: readonly BundleSkill[];
}

/** One flagged support file: a script or hook the owner must accept. */
export interface FlaggedFile {
  readonly skill: string;
  readonly path: string;
  readonly reason: "script" | "hooks";
}

export interface ImportPlan {
  readonly skills: readonly BundleSkill[];
  readonly flagged: readonly FlaggedFile[];
  /** Names that already exist; importing needs an explicit resolution. */
  readonly collisions: readonly string[];
}

const SCRIPT_EXTENSIONS = new Set([
  ".sh", ".bash", ".zsh", ".py", ".js", ".mjs", ".cjs", ".ts", ".rb", ".pl",
  ".ps1", ".bat", ".cmd", ".exe", ".com", ".dll", ".so", ".dylib",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Why `path` may not be a support file, or null when it is safe. */
export function bundlePathProblem(path: unknown): string | null {
  if (typeof path !== "string" || path.length === 0) return "a support file needs a path";
  if (path.includes("\0")) return `support file path "${path}" contains a NUL byte`;
  if (path.includes("\\")) return `support file path "${path}" must use forward slashes`;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return `support file path "${path}" is absolute`;
  const parts = path.split("/");
  if (parts.length > 6) return `support file path "${path}" is nested too deep`;
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      return `support file path "${path}" escapes the skill directory`;
    }
  }
  if (path === "SKILL.md") return "a support file may not replace SKILL.md";
  return null;
}

/** Script/hook classification for one support file, or null when inert text. */
export function flaggedReason(path: string, content: string): FlaggedFile["reason"] | null {
  const base = path.split("/").at(-1) ?? path;
  if (base === "hooks.json" || path.startsWith("hooks/") || path.includes("/hooks/")) return "hooks";
  const dot = base.lastIndexOf(".");
  if (dot > 0 && SCRIPT_EXTENSIONS.has(base.slice(dot).toLowerCase())) return "script";
  if (content.startsWith("#!")) return "script";
  return null;
}

function validSkill(raw: unknown): BundleSkill {
  const record = asRecord(raw);
  if (record === null) throw new Error("a bundled skill must be an object");
  const name = typeof record["name"] === "string" ? record["name"].trim() : "";
  if (normaliseSkillName(name) !== name) {
    throw new Error(`skill name "${name}" is not a lower-case slug; rename it before importing`);
  }
  const description =
    typeof record["description"] === "string" ? record["description"].replace(/\s+/g, " ").trim() : "";
  if (description.length === 0 || description.length > MAX_DESCRIPTION_CHARS) {
    throw new Error(`skill "${name}" needs a description of at most ${String(MAX_DESCRIPTION_CHARS)} characters`);
  }
  const body = typeof record["body"] === "string" ? record["body"].trim() : "";
  if (body.length === 0 || body.length > MAX_BODY_CHARS) {
    throw new Error(`skill "${name}" needs a body of at most ${String(MAX_BODY_CHARS)} characters`);
  }
  const rawFiles = record["files"] === undefined ? [] : record["files"];
  if (!Array.isArray(rawFiles) || rawFiles.length > MAX_SKILL_FILES) {
    throw new Error(`skill "${name}" may carry at most ${String(MAX_SKILL_FILES)} support files`);
  }
  const files: BundleFile[] = [];
  const seen = new Set<string>();
  let total = body.length;
  for (const rawFile of rawFiles) {
    const file = asRecord(rawFile);
    const problem = bundlePathProblem(file?.["path"]);
    if (file === null || problem !== null) throw new Error(problem ?? `skill "${name}" has a broken support file`);
    const path = file["path"] as string;
    if (seen.has(path)) throw new Error(`skill "${name}" lists support file "${path}" twice`);
    seen.add(path);
    const content = typeof file["content"] === "string" ? file["content"] : null;
    if (content === null || content.length > MAX_FILE_CHARS || content.includes("\0")) {
      throw new Error(`support file "${path}" must be text of at most ${String(MAX_FILE_CHARS)} characters`);
    }
    total += content.length;
    files.push({ path, content });
  }
  if (total > MAX_SKILL_TOTAL_CHARS) throw new Error(`skill "${name}" is too large to import`);
  return { name, description, body, files };
}

/** Parse one `SKILL.md`: frontmatter name and description are required. */
function skillFromMarkdown(text: string): BundleSkill {
  const parsed = parseFrontmatter(text);
  if (parsed.name === undefined || parsed.description === undefined) {
    throw new Error("a SKILL.md import needs frontmatter with name and description");
  }
  // Frontmatter keys beyond name/description (hooks, commands, ...) are not
  // carried: only the two known keys ever reach a skill.
  return validSkill({ name: parsed.name, description: parsed.description, body: parsed.body, files: [] });
}

/**
 * Read an import payload — bundle JSON or one SKILL.md — into validated
 * skills. Throws with the reason on the first problem; nothing is written
 * by this module, so a refused import changes nothing.
 */
export function parseSkillImport(text: string): BundleSkill[] {
  if (typeof text !== "string" || text.trim().length === 0) throw new Error("nothing to import");
  if (text.length > MAX_BUNDLE_CHARS) {
    throw new Error(`the import is ${String(text.length)} characters; the limit is ${String(MAX_BUNDLE_CHARS)}`);
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return [skillFromMarkdown(trimmed)];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("the import is neither a skill bundle nor a SKILL.md");
  }
  const record = asRecord(parsed);
  if (record === null || record["format"] !== SKILL_BUNDLE_FORMAT) {
    throw new Error(`the import is not a ${SKILL_BUNDLE_FORMAT} file`);
  }
  if (record["version"] !== SKILL_BUNDLE_VERSION) {
    throw new Error(`unsupported skill bundle version ${String(record["version"])}`);
  }
  const rawSkills = record["skills"];
  if (!Array.isArray(rawSkills) || rawSkills.length === 0 || rawSkills.length > MAX_BUNDLE_SKILLS) {
    throw new Error(`a bundle holds between 1 and ${String(MAX_BUNDLE_SKILLS)} skills`);
  }
  const skills = rawSkills.map(validSkill);
  const names = new Set<string>();
  for (const skill of skills) {
    if (names.has(skill.name)) throw new Error(`the bundle lists skill "${skill.name}" twice`);
    names.add(skill.name);
  }
  return skills;
}

/** The plan the owner confirms: collisions and flagged files, up front. */
export function planSkillImport(skills: readonly BundleSkill[], existing: ReadonlySet<string>): ImportPlan {
  const flagged: FlaggedFile[] = [];
  for (const skill of skills) {
    for (const file of skill.files) {
      const reason = flaggedReason(file.path, file.content);
      if (reason !== null) flagged.push({ skill: skill.name, path: file.path, reason });
    }
  }
  return {
    skills,
    flagged,
    collisions: skills.filter((skill) => existing.has(skill.name)).map((skill) => skill.name),
  };
}

/** Serialise skills as the portable bundle file. */
export function renderSkillBundle(skills: readonly BundleSkill[], exportedAt: string): string {
  const bundle: SkillBundle = {
    format: SKILL_BUNDLE_FORMAT,
    version: SKILL_BUNDLE_VERSION,
    exportedAt,
    skills,
  };
  return `${JSON.stringify(bundle, null, 2)}\n`;
}
