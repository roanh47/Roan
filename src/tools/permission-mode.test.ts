import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Tool } from "../types.js";
import { guardTool } from "./guard.js";
import { gateAsk, modeAsks, parsePermissionMode, toolKind, type PermissionMode } from "./permission-mode.js";

const gate = (mode: PermissionMode, tool: string, ruleAsk = false, approved = false): boolean =>
  gateAsk({ mode, tool, ruleAsk, approved });

describe("permission modes", () => {
  it("open is today's behaviour: only an ask rule asks", () => {
    for (const tool of ["read_file", "write_file", "run_shell", "delete_path", "some_mcp_tool"]) {
      assert.equal(gate("open", tool), false, tool);
      assert.equal(gate("open", tool, true), true, tool);
    }
  });

  it("accept-edits frees edits and asks for everything else that changes something", () => {
    for (const tool of ["write_file", "edit_file", "mkdir", "move_path"]) {
      assert.equal(gate("accept-edits", tool), false, tool);
    }
    for (const tool of ["run_shell", "process", "browser", "computer", "send_webhook", "delete_file", "delete_path", "delegate", "todo", "memory", "run_on_node", "some_mcp_tool"]) {
      assert.equal(gate("accept-edits", tool), true, tool);
    }
  });

  it("ask asks for edits too", () => {
    for (const tool of ["write_file", "edit_file", "run_shell", "delete_path", "some_mcp_tool"]) {
      assert.equal(gate("ask", tool), true, tool);
    }
  });

  it("read-only tools never ask because of the mode", () => {
    for (const mode of ["ask", "accept-edits", "open"] as const) {
      for (const tool of ["read_file", "list_dir", "grep", "web_search", "git_status", "chart", "ask_user"]) {
        assert.equal(modeAsks(mode, tool), false, `${mode} ${tool}`);
        assert.equal(toolKind(tool), "read-only", tool);
      }
    }
  });

  it("a learned allow silences the mode and the rule; an ask rule survives accept-edits", () => {
    assert.equal(gate("ask", "run_shell", true, true), false);
    assert.equal(gate("accept-edits", "write_file", true), true);
    assert.equal(gate("ask", "read_file", true), true);
  });

  it("unknown settings values fall back to open", () => {
    assert.equal(parsePermissionMode("ask"), "ask");
    assert.equal(parsePermissionMode("accept-edits"), "accept-edits");
    assert.equal(parsePermissionMode("bypass"), "open");
    assert.equal(parsePermissionMode(undefined), "open");
  });

  it("a dangerous shell line asks in every mode, even open with a learned allow", async () => {
    const shell: Tool = {
      name: "run_shell",
      description: "shell",
      parameters: { type: "object", properties: {} },
      async run() {
        return "ran";
      },
    };
    for (const mode of ["ask", "accept-edits", "open"] as const) {
      let asked = 0;
      const guarded = guardTool(shell, {
        // The gate result the turn would compute, learned allow included.
        ask: gate(mode, "run_shell", false, true),
        askPermission: async () => {
          asked += 1;
          return "deny";
        },
      });
      await assert.rejects(guarded.run({ command: "rm -rf /" }, { cwd: "." }), /refused/);
      assert.equal(asked, 1, mode);
    }
  });
});
