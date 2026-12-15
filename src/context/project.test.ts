import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  loadProjectInstructions,
  MAX_PROJECT_FILE_CHARS,
  MAX_PROJECT_TOTAL_CHARS,
} from "./project.js";
import { buildSystemPrompt } from "./prompt.js";
import { SkillLibrary } from "./skills.js";

async function workspace(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "roan-project-"));
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("no instruction files means no block", async () => {
  const { root, cleanup } = await workspace();
  try {
    const loaded = await loadProjectInstructions(root, root);
    assert.deepEqual(loaded.files, []);
    assert.equal(loaded.text, "");
    const prompt = buildSystemPrompt({ base: "You are Roan.", project: loaded.text });
    assert.doesNotMatch(prompt, /# Project instructions/);
  } finally {
    await cleanup();
  }
});

test("root AGENTS.md and CLAUDE.md load, AGENTS first, into the prompt after the home rules", async () => {
  const { root, cleanup } = await workspace();
  try {
    await writeFile(join(root, "AGENTS.md"), "Use tabs.", "utf8");
    await writeFile(join(root, "CLAUDE.md"), "Run the tests.", "utf8");
    const loaded = await loadProjectInstructions(root, root);
    assert.deepEqual(
      loaded.files.map((file) => file.relativePath),
      ["AGENTS.md", "CLAUDE.md"],
    );
    const prompt = buildSystemPrompt({
      base: "You are Roan.",
      rules: "Home rule.",
      project: loaded.text,
      user: "likes short answers",
    });
    const order = ["Home rule.", "# Project instructions", "Use tabs.", "Run the tests.", "likes short answers"];
    const positions = order.map((part) => prompt.indexOf(part));
    assert.ok(positions.every((position) => position >= 0), prompt);
    for (let i = 1; i < positions.length; i++) {
      assert.ok(positions[i]! > positions[i - 1]!, `${order[i]} after ${order[i - 1]}`);
    }
  } finally {
    await cleanup();
  }
});

test("nested files load outermost first, down to the working folder only", async () => {
  const { root, cleanup } = await workspace();
  try {
    await writeFile(join(root, "AGENTS.md"), "root rule", "utf8");
    await mkdir(join(root, "notes", "deep"), { recursive: true });
    await writeFile(join(root, "notes", "AGENTS.md"), "notes rule", "utf8");
    await writeFile(join(root, "notes", "deep", "CLAUDE.md"), "deep rule", "utf8");
    await mkdir(join(root, "other"), { recursive: true });
    await writeFile(join(root, "other", "AGENTS.md"), "other rule", "utf8");

    const loaded = await loadProjectInstructions(root, join(root, "notes", "deep"));
    assert.deepEqual(
      loaded.files.map((file) => file.relativePath),
      ["AGENTS.md", "notes/AGENTS.md", "notes/deep/CLAUDE.md"],
    );
    assert.doesNotMatch(loaded.text, /other rule/);
    assert.match(loaded.text, /later one wins/);

    // A folder outside the synced workspace loads only the root files:
    // unsynced instructions would differ per device.
    const outside = await loadProjectInstructions(root, join(root, "..", "elsewhere"));
    assert.deepEqual(
      outside.files.map((file) => file.relativePath),
      ["AGENTS.md"],
    );
  } finally {
    await cleanup();
  }
});

test("per-file and total caps truncate with a marker", async () => {
  const { root, cleanup } = await workspace();
  try {
    await writeFile(join(root, "AGENTS.md"), "a".repeat(MAX_PROJECT_FILE_CHARS + 500), "utf8");
    await writeFile(join(root, "CLAUDE.md"), "b".repeat(MAX_PROJECT_FILE_CHARS + 500), "utf8");
    await mkdir(join(root, "sub"), { recursive: true });
    await writeFile(join(root, "sub", "AGENTS.md"), "c".repeat(MAX_PROJECT_FILE_CHARS + 500), "utf8");
    await writeFile(join(root, "sub", "CLAUDE.md"), "d".repeat(MAX_PROJECT_FILE_CHARS + 500), "utf8");

    const loaded = await loadProjectInstructions(root, join(root, "sub"));
    const total = loaded.files.reduce((sum, file) => sum + file.text.length, 0);
    assert.ok(total <= MAX_PROJECT_TOTAL_CHARS, `total ${String(total)} within cap`);
    assert.ok(loaded.files.every((file) => file.text.length <= MAX_PROJECT_FILE_CHARS));
    assert.ok(loaded.files.some((file) => file.truncated));
    assert.match(loaded.text, /\[truncated:/);
  } finally {
    await cleanup();
  }
});

test("a symlinked instruction file is skipped, never followed out of the workspace", async () => {
  const { root, cleanup } = await workspace();
  const outside = await mkdtemp(join(tmpdir(), "roan-outside-"));
  try {
    await writeFile(join(outside, "secret.md"), "the config key lives here", "utf8");
    await symlink(join(outside, "secret.md"), join(root, "AGENTS.md"));
    await writeFile(join(root, "CLAUDE.md"), "real rule", "utf8");
    const loaded = await loadProjectInstructions(root, root);
    assert.deepEqual(
      loaded.files.map((file) => file.relativePath),
      ["CLAUDE.md"],
    );
    assert.doesNotMatch(loaded.text, /config key/);
  } finally {
    await cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});

test("project skills merge with home skills, and the home skill wins a clash", async () => {
  const { root, cleanup } = await workspace();
  try {
    const home = join(root, "home-skills");
    const project = join(root, "synced", "skills");
    for (const [dir, name, description] of [
      [join(project, "deploy"), "deploy", "project deploy"],
      [join(project, "review"), "review", "project review"],
      [join(home, "review"), "review", "home review"],
      [join(home, "notes"), "notes", "home notes"],
    ] as const) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nBody of ${description}.\n`, "utf8");
    }
    const library = new SkillLibrary({ home, project });
    const all = await library.list();
    assert.deepEqual(
      all.map((skill) => `${skill.name}:${skill.origin}`),
      ["deploy:project", "notes:home", "review:home"],
    );
    assert.match(await library.view("review"), /Body of home review/);
    assert.match(await library.view("deploy"), /Body of project deploy/);
    assert.match(await library.index(), /- deploy: project deploy/);

    // The single-root form still reads only the home.
    const homeOnly = new SkillLibrary(home);
    assert.deepEqual(
      (await homeOnly.list()).map((skill) => skill.name),
      ["notes", "review"],
    );
  } finally {
    await cleanup();
  }
});
