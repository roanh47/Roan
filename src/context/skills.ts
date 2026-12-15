import { promises as fs } from "node:fs";
import path from "node:path";

import { parseFrontmatter, type Frontmatter } from "./frontmatter.js";

/**
 * Skills are instructions the agent reads only when a task calls for them.
 *
 * A skill is a directory under `~/.Roan/skills` with a `SKILL.md` in it. The
 * frontmatter says what it is for; that one line is all the agent carries in
 * its prompt. The body is loaded on demand, so ten skills that are each a page
 * long cost the context almost nothing until one is actually used.
 *
 * A project may ship its own skills in `skills/` at the root of the synced
 * workspace, next to its AGENTS.md. The library reads both roots: project
 * skills first, then home skills, and a home skill wins a name clash — the
 * project offers a procedure, the owner's own version of it is the one that
 * runs, and saving or deleting in the Skills screen (which writes the home)
 * always has the visible effect. Both roots travel with the chain: the home
 * in the env, the project folder as workspace files.
 */
export interface SkillSummary {
  readonly name: string;
  readonly description: string;
  readonly dir: string;
  /** Which root it came from: the owner's home, or the synced project. */
  readonly origin: "home" | "project";
  /** Support files next to SKILL.md, relative to the skill directory. */
  readonly files: readonly string[];
}

export class SkillLibrary {
  private readonly roots: readonly { dir: string; origin: "home" | "project" }[];

  /**
   * One root (the home skills folder) or both: `home` and the project's
   * `skills/` in the synced workspace. Home wins a name clash.
   */
  constructor(root: string | { home: string; project?: string }) {
    this.roots =
      typeof root === "string"
        ? [{ dir: root, origin: "home" }]
        : [
            ...(root.project !== undefined ? [{ dir: root.project, origin: "project" as const }] : []),
            { dir: root.home, origin: "home" as const },
          ];
  }

  /** Every skill on disk, sorted by name. A broken skill is skipped, not fatal. */
  async list(): Promise<readonly SkillSummary[]> {
    const byName = new Map<string, SkillSummary>();
    // Project first, home second: a later root replaces an earlier skill
    // of the same name, so the owner's own version is the one that runs.
    for (const root of this.roots) {
      for (const skill of await this.listRoot(root.dir, root.origin)) {
        byName.set(skill.name, skill);
      }
    }
    return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  private async listRoot(root: string, origin: "home" | "project"): Promise<SkillSummary[]> {
    let names: string[];
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const found: SkillSummary[] = [];
    for (const name of names.sort()) {
      const dir = path.join(root, name);
      let raw: string;
      try {
        raw = await fs.readFile(path.join(dir, "SKILL.md"), "utf8");
      } catch {
        continue;
      }
      const parsed = parseFrontmatter(raw);
      found.push({
        name: parsed.name ?? name,
        description: parsed.description ?? "",
        dir,
        origin,
        files: await this.files(dir),
      });
    }
    return found;
  }

  /** The one-line-per-skill block the system prompt carries. */
  async index(): Promise<string> {
    const all = await this.list();
    return all.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n");
  }

  /** The whole skill, plus a note about which files came with it. */
  async view(name: string): Promise<string> {
    const found = (await this.list()).find((skill) => skill.name === name);
    if (found === undefined) {
      const known = (await this.list()).map((skill) => skill.name).join(", ");
      throw new Error(`no skill "${name}"${known.length > 0 ? `; there are: ${known}` : ""}`);
    }
    return readSkillFile(found);
  }

  /** One support file inside a skill, e.g. `references/api.md`. */
  async viewFile(name: string, file: string): Promise<string> {
    const found = (await this.list()).find((skill) => skill.name === name);
    if (found === undefined) throw new Error(`no skill "${name}"`);
    if (!found.files.includes(file)) {
      throw new Error(`${file} is not part of "${name}"; available: ${found.files.join(", ")}`);
    }
    return readSkillFile(found, file);
  }

  private async files(dir: string): Promise<readonly string[]> {
    const out: string[] = [];
    async function walk(current: string, prefix: string): Promise<void> {
      let entries;
      try {
        entries = await fs.readdir(current, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name === "SKILL.md") continue;
        const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) await walk(path.join(current, entry.name), rel);
        else out.push(rel);
      }
    }
    await walk(dir, "");
    return out.sort();
  }
}

async function readSkillFile(skill: SkillSummary, file?: string): Promise<string> {
  const target = file === undefined ? path.join(skill.dir, "SKILL.md") : path.join(skill.dir, file);
  const raw = await fs.readFile(target, "utf8");
  if (file !== undefined) return raw;
  const parsed = parseFrontmatter(raw);
  const trailer =
    skill.files.length === 0
      ? ""
      : `\n\nFiles with this skill (read with skill_file): ${skill.files.join(", ")}`;
  return `${parsed.body.trim()}${trailer}`;
}
