import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundlePathProblem, parseSkillImport, planSkillImport, renderSkillBundle } from "./bundle.js";
import { diffSkillText } from "./diff.js";
import { foldSkillProposals } from "./fold.js";
import { proposalEvent } from "./proposal.js";

const skill = {
  name: "deploy-site",
  description: "How to deploy the site",
  body: "1. build\n2. push",
  files: [{ path: "references/notes.md", content: "notes" }],
};

describe("skill bundle", () => {
  it("round-trips through export and import", () => {
    const text = renderSkillBundle([skill], "2026-12-15T00:00:00.000Z");
    assert.deepEqual(parseSkillImport(text), [skill]);
  });

  it("imports a single SKILL.md only with frontmatter name and description", () => {
    const md = "---\nname: deploy-site\ndescription: How to deploy\n---\n\n1. build\n";
    assert.equal(parseSkillImport(md)[0]?.name, "deploy-site");
    assert.throws(() => parseSkillImport("# Deploy\n\n1. build\n"), /frontmatter/);
    assert.throws(() => parseSkillImport("---\nname: deploy-site\n---\n\n1. build\n"), /frontmatter/);
  });

  it("refuses non-slug names instead of silently renaming", () => {
    const text = renderSkillBundle([{ ...skill, name: "Deploy Site!" }], "now");
    assert.throws(() => parseSkillImport(text), /not a lower-case slug/);
  });

  it("refuses paths that escape the skill directory", () => {
    for (const path of ["../evil.md", "/etc/passwd", "a/../../evil", "a\\evil.md", "SKILL.md", "./x.md", "a//b.md"]) {
      assert.notEqual(bundlePathProblem(path), null, path);
    }
    assert.equal(bundlePathProblem("references/api.md"), null);
    const text = renderSkillBundle(
      [{ ...skill, files: [{ path: "../hooks.json", content: "{}" }] }],
      "now",
    );
    assert.throws(() => parseSkillImport(text), /escapes/);
  });

  it("caps bundle, body and file sizes", () => {
    assert.throws(() => parseSkillImport("x".repeat(512_001)), /limit/);
    const bigBody = renderSkillBundle([{ ...skill, body: "x".repeat(20_001) }], "now");
    assert.throws(() => parseSkillImport(bigBody), /body/);
    const many = renderSkillBundle(
      [{ ...skill, files: Array.from({ length: 21 }, (_, i) => ({ path: `f${String(i)}.md`, content: "x" })) }],
      "now",
    );
    assert.throws(() => parseSkillImport(many), /support files/);
  });

  it("flags scripts and hooks and names collisions in the plan", () => {
    const imported = parseSkillImport(
      renderSkillBundle(
        [
          {
            ...skill,
            files: [
              { path: "scripts/run.sh", content: "echo hi" },
              { path: "hooks.json", content: "{}" },
              { path: "notes.md", content: "#!/bin/sh\necho hi" },
              { path: "references/ok.md", content: "plain" },
            ],
          },
        ],
        "now",
      ),
    );
    const plan = planSkillImport(imported, new Set(["deploy-site"]));
    assert.deepEqual(plan.collisions, ["deploy-site"]);
    assert.deepEqual(
      plan.flagged.map((file) => `${file.path}:${file.reason}`),
      ["scripts/run.sh:script", "hooks.json:hooks", "notes.md:script"],
    );
  });

  it("refuses a foreign format, a wrong version and duplicate names", () => {
    assert.throws(() => parseSkillImport('{"format":"other","version":1,"skills":[]}'), /not a roan-skill-bundle/);
    const bundle = JSON.parse(renderSkillBundle([skill], "now")) as Record<string, unknown>;
    assert.throws(() => parseSkillImport(JSON.stringify({ ...bundle, version: 2 })), /version/);
    assert.throws(() => parseSkillImport(renderSkillBundle([skill, skill], "now")), /twice/);
  });
});

describe("skill diff", () => {
  it("marks added, removed and kept lines", () => {
    const diff = diffSkillText("one\ntwo\nthree", "one\nTWO\nthree\nfour");
    assert.equal(diff.added, 2);
    assert.equal(diff.removed, 1);
    assert.deepEqual(
      diff.lines.map((line) => `${line.kind}:${line.text}`),
      ["same:one", "del:two", "add:TWO", "same:three", "add:four"],
    );
  });

  it("refuses to diff past the line cap", () => {
    const big = Array.from({ length: 401 }, (_, i) => `line ${String(i)}`).join("\n");
    assert.equal(diffSkillText(big, "x").tooLarge, true);
  });
});

describe("proposal provenance and edited approval", () => {
  it("carries the source session and node through the fold", () => {
    const draft = { name: "deploy-site", description: "How", body: "1. build" };
    const events = [
      { type: "env", seq: 1, node: "node-a", ts: 5, data: proposalEvent(draft, "skill:deploy-site:x", "session-9").data },
    ];
    const [proposal] = foldSkillProposals(events);
    assert.equal(proposal?.source, "session-9");
    assert.equal(proposal?.node, "node-a");
    assert.equal(proposal?.ts, 5);
  });

  it("approval with edited text lands the edit, not the draft", () => {
    const draft = { name: "deploy-site", description: "How", body: "1. build" };
    const events = [
      { type: "env", seq: 1, data: proposalEvent(draft, "skill:deploy-site:x").data },
      {
        type: "env",
        seq: 2,
        data: {
          kind: "skill_approval",
          id: "skill:deploy-site:x",
          status: "approved",
          name: "deploy-site",
          description: "How, corrected",
          body: "1. build\n2. test",
        },
      },
    ];
    const [proposal] = foldSkillProposals(events);
    assert.equal(proposal?.status, "approved");
    assert.equal(proposal?.body, "1. build\n2. test");
    assert.equal(proposal?.description, "How, corrected");
    assert.equal(proposal?.edited, true);
  });
});
