import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseFrontmatter } from "./frontmatter.js";

describe("frontmatter", () => {
  it("reads name and description and keeps the body intact", () => {
    const parsed = parseFrontmatter(
      "---\nname: my-skill\ndescription: Does a thing\n---\nBody line\n\nMore.\n",
    );
    assert.deepEqual(parsed, {
      name: "my-skill",
      description: "Does a thing",
      body: "Body line\n\nMore.\n",
    });
  });

  it("no fence means the whole input is the body", () => {
    assert.deepEqual(parseFrontmatter("just text\n---\nnot frontmatter"), {
      body: "just text\n---\nnot frontmatter",
    });
    assert.deepEqual(parseFrontmatter(""), { body: "" });
    // An opening fence with no closing fence is body, not a half-parse.
    assert.deepEqual(parseFrontmatter("---\nname: x\nno close"), {
      body: "---\nname: x\nno close",
    });
  });

  it("handles CRLF fences and lines", () => {
    const parsed = parseFrontmatter("---\r\nname: win\r\ndescription: d\r\n---\r\nBody");
    assert.deepEqual(parsed, { name: "win", description: "d", body: "Body" });
  });

  it("strips surrounding quotes and trims values", () => {
    const parsed = parseFrontmatter(
      "---\nname: \"quoted name\"\ndescription: 'single quoted'\n---\nB",
    );
    assert.equal(parsed.name, "quoted name");
    assert.equal(parsed.description, "single quoted");
  });

  it("unknown keys are dropped and malformed lines skipped, not fatal", () => {
    const parsed = parseFrontmatter(
      "---\nname: kept\nversion: 3\nthis line has no colon\n: orphan\ndescription: also kept\n---\nB",
    );
    assert.deepEqual(parsed, { name: "kept", description: "also kept", body: "B" });
  });

  it("a value may contain colons; only the first splits", () => {
    const parsed = parseFrontmatter("---\ndescription: time: 12:30 sharp\n---\nB");
    assert.equal(parsed.description, "time: 12:30 sharp");
  });

  it("the last duplicate key wins and an empty body is allowed", () => {
    const parsed = parseFrontmatter("---\nname: first\nname: second\n---\n");
    assert.deepEqual(parsed, { name: "second", body: "" });
    assert.deepEqual(parseFrontmatter("---\nname: x\n---"), { name: "x", body: "" });
  });

  it("a fence later in the document is not frontmatter", () => {
    const raw = "intro\n---\nname: x\n---\nbody";
    assert.deepEqual(parseFrontmatter(raw), { body: raw });
  });
});
