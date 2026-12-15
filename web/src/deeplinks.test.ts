import { describe, expect, test } from "vitest";

import { linkFromLocation } from "./deeplinks.js";

describe("linkFromLocation", () => {
  test("no link is no action", () => {
    expect(linkFromLocation("", "")).toBeNull();
    expect(linkFromLocation("?foo=bar", "#section")).toBeNull();
  });

  test("a settings link opens that page", () => {
    expect(linkFromLocation("?link=roan%3A%2F%2Fsettings%2Fdevices", "")).toEqual({
      kind: "settings",
      page: "devices",
    });
  });

  test("a session link and a chat link carry their payload", () => {
    expect(linkFromLocation("#roan://session/session-1", "")).toBeNull();
    expect(linkFromLocation("", "#roan://session/session-1")).toEqual({ kind: "session", session: "session-1" });
    expect(linkFromLocation("", "#roan://chat?text=hello%20there")).toEqual({
      kind: "chat",
      text: "hello there",
    });
  });

  test("a bad link is an error with a reason, not an exception", () => {
    const bad = linkFromLocation("?link=roan%3A%2F%2Fnope", "");
    expect(bad?.kind).toBe("invalid");
  });

  test("a join link gives the code, and an expired one is refused", () => {
    const link = "roan://join?chain=c1&code=join-code-123&expires=2026-12-02T23:00:00Z";
    expect(linkFromLocation(`?link=${encodeURIComponent(link)}`, "", new Date("2026-12-02T10:00:00Z").getTime())).toEqual({
      kind: "join",
      code: "join-code-123",
    });
    const expired = linkFromLocation(
      `?link=${encodeURIComponent(link)}`,
      "",
      new Date("2026-12-03T10:00:00Z").getTime(),
    );
    expect(expired?.kind).toBe("invalid");
  });
});

import { linkFromRaw } from "./deeplinks.js";

describe("linkFromRaw (the OS path)", () => {
  test("session, settings, chat and join route like the URL path", () => {
    expect(linkFromRaw("roan://session/abc")).toEqual({ kind: "session", session: "abc" });
    expect(linkFromRaw("roan://settings/devices")).toEqual({ kind: "settings", page: "devices" });
    expect(linkFromRaw("roan://chat?text=hi")).toEqual({ kind: "chat", text: "hi" });
    const join = "roan://join?chain=c1&code=join-code-123&expires=2999-01-01T00:00:00Z";
    expect(linkFromRaw(join)).toEqual({ kind: "join", code: "join-code-123" });
  });

  test("anything else is refused with a reason, never thrown", () => {
    expect(linkFromRaw("https://example.com").kind).toBe("invalid");
    expect(linkFromRaw("roan://nope").kind).toBe("invalid");
    expect(linkFromRaw("").kind).toBe("invalid");
    expect(linkFromRaw("  roan://session/abc  ")).toEqual({ kind: "session", session: "abc" });
  });
});
