import type { MemoryStore } from "../context/memory.js";
import { placesPrompt } from "../context/places.js";
import { loadProjectInstructions } from "../context/project.js";
import { buildSystemPrompt } from "../context/prompt.js";
import type { SkillLibrary } from "../context/skills.js";
import { readGuideFile } from "./bootstrap.js";
import type { RoanPaths } from "./paths.js";

/**
 * The daemon's prompt assembly, in one place the walking tests can walk.
 *
 * This used to be an anonymous closure in main.ts, which meant the walking
 * harness stubbed the whole prompt and project instructions (C51) were
 * never proven to reach a turn. Main and the harness now build the prompt
 * through this same function: base, places, the home guide files, the
 * project's own AGENTS.md / CLAUDE.md nested from the turn's folder, who
 * the owner is, what was learned, and the skill index (home and project
 * skills alike — the library reads both roots).
 */

const SYSTEM_PROMPT = [
  "You are Roan, an agent running on one of the user's machines.",
  "You work inside the user's folder and you have tools to read, write, search and run commands.",
  "Read a file before you change it. Never invent file contents.",
  "Run the build or the tests after changing something, and report what actually happened.",
].join("\n");

/** Builds the per-turn prompt function the daemon hands its turns. */
export function createAgentPrompt(
  paths: RoanPaths,
  memory: MemoryStore,
  skills: SkillLibrary,
): (cwd?: string) => Promise<string> {
  return async (cwd?: string) =>
    buildSystemPrompt({
      // Roan is told where things go on this device, with its real paths:
      // nothing about a folder name says "this one is copied everywhere".
      base: `${SYSTEM_PROMPT}\n\n${placesPrompt({
        home: paths.home,
        workspace: paths.workspace,
        syncedWorkspace: paths.syncedWorkspace,
      })}`,
      soul: await readGuideFile(paths, "SOUL.md"),
      rules: await readGuideFile(paths, "AGENTS.md"),
      // The project's own AGENTS.md / CLAUDE.md from the synced
      // workspace, nested from the turn's folder up to the root.
      project: (await loadProjectInstructions(paths.syncedWorkspace, cwd ?? paths.syncedWorkspace)).text,
      user: await memory.render("user"),
      memory: await memory.render("memory"),
      skills: await skills.index(),
    });
}
