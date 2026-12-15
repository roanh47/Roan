import { describe, expect, it } from "vitest";
import { filterAuditEntries, type AuditEntryView } from "./AuditPanel";

const ENTRIES: AuditEntryView[] = [
  { seq: 3, at: 3, tool: "run_shell", decision: "deny", paths: [], reason: "the user refused" },
  { seq: 2, at: 2, tool: "read_file", decision: "allow", paths: ["/w/a.md"], reason: "fine" },
  { seq: 1, at: 1, tool: "write_file", decision: "ask", paths: ["/w/b.md"], reason: "owner approved" },
];

describe("filterAuditEntries", () => {
  it("filters by decision", () => {
    expect(filterAuditEntries(ENTRIES, "deny", "").map((entry) => entry.seq)).toEqual([3]);
    expect(filterAuditEntries(ENTRIES, "all", "")).toHaveLength(3);
  });

  it("filters by tool, path or reason, case-insensitively", () => {
    expect(filterAuditEntries(ENTRIES, "all", "READ").map((entry) => entry.seq)).toEqual([2]);
    expect(filterAuditEntries(ENTRIES, "all", "b.md").map((entry) => entry.seq)).toEqual([1]);
    expect(filterAuditEntries(ENTRIES, "all", "refused").map((entry) => entry.seq)).toEqual([3]);
    expect(filterAuditEntries(ENTRIES, "allow", "refused")).toEqual([]);
  });
});
