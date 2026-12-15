/**
 * Doctor checks: the daemon's structured answer becomes pass/fail/warn
 * rows, and the copy text is the daemon's own rendering verbatim.
 */

import { describe, expect, it } from "vitest";

import { doctorChecks, doctorDiagnosticsText, type DoctorReply } from "./doctor.js";

const healthy: DoctorReply = {
  ok: true,
  text: "appVersion: 0.1.9\nchainCheck: ok",
  health: { version: "0.1.9", chain: "chain-1234567890", head: 42, peers: 2, dataPath: "~/.Roan" },
  diagnostics: { appVersion: "0.1.9", platform: "linux", arch: "x64", providerId: "groq", model: "llama" },
  chainCheck: { ok: true, count: 42, head: 42, problems: [] },
};

describe("doctorChecks", () => {
  it("a healthy daemon passes every check", () => {
    const checks = doctorChecks(healthy);
    expect(checks.map((check) => check.label)).toEqual([
      "Daemon",
      "Chain",
      "Chain integrity",
      "Other devices",
      "Model",
      "Data folder",
    ]);
    expect(checks.filter((check) => check.status === "fail")).toHaveLength(0);
    expect(checks.find((check) => check.label === "Chain integrity")?.detail).toContain("42 events");
    expect(checks.find((check) => check.label === "Model")?.detail).toBe("llama via groq");
  });

  it("chain problems fail, naming them", () => {
    const checks = doctorChecks({
      ...healthy,
      chainCheck: { ok: false, count: 40, head: 42, problems: ["gap at seq 7", "duplicate id at seq 9"] },
    });
    const integrity = checks.find((check) => check.label === "Chain integrity");
    expect(integrity?.status).toBe("fail");
    expect(integrity?.detail).toContain("gap at seq 7");
  });

  it("no chain, no peers and no model warn instead of failing", () => {
    const checks = doctorChecks({
      ok: true,
      health: { version: "0.1.9", chain: null, peers: 0 },
      diagnostics: {},
      chainCheck: null,
    });
    expect(checks.find((check) => check.label === "Chain")?.status).toBe("warn");
    expect(checks.find((check) => check.label === "Chain integrity")?.status).toBe("warn");
    expect(checks.find((check) => check.label === "Other devices")?.status).toBe("warn");
    expect(checks.find((check) => check.label === "Model")?.status).toBe("warn");
    expect(checks.find((check) => check.label === "Daemon")?.status).toBe("pass");
  });

  it("a refused doctor request is one fail row with the reason", () => {
    const checks = doctorChecks({ ok: false, error: "socket closed" });
    expect(checks).toEqual([{ label: "Daemon", status: "fail", detail: "socket closed" }]);
  });

  it("copy text is the daemon's rendering, or the checks when there is none", () => {
    expect(doctorDiagnosticsText(healthy)).toBe("appVersion: 0.1.9\nchainCheck: ok");
    expect(doctorDiagnosticsText({ ok: false, error: "nope" })).toContain("FAIL Daemon: nope");
  });
});
