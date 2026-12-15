import { describe, expect, test, vi } from "vitest";
import { parseFrame, type NotifyFrame } from "./chain.js";
import { showNotification, type NotifyEnv } from "./notifications.js";

const frame: NotifyFrame = {
  t: "notify",
  kind: "turn_done",
  title: "Roan finished",
  body: "The turn you started is done.",
  session: "session-1",
};

function env(overrides: Partial<NotifyEnv> = {}): NotifyEnv {
  return {
    inApp: false,
    focused: false,
    permission: "granted",
    native: vi.fn(async () => true),
    web: vi.fn(),
    ...overrides,
  };
}

describe("showNotification", () => {
  test("a focused window is not notified about itself", async () => {
    const e = env({ focused: true });
    expect(await showNotification(frame, () => undefined, e)).toBe("focused");
    expect(e.web).not.toHaveBeenCalled();
    expect(e.native).not.toHaveBeenCalled();
  });

  test("in the app the shell shows it, whatever the web permission says", async () => {
    const e = env({ inApp: true, permission: null });
    expect(await showNotification(frame, () => undefined, e)).toBe("shown");
    expect(e.native).toHaveBeenCalledWith("Roan finished", "The turn you started is done.");
  });

  test("a shell refusal is reported, not hidden", async () => {
    const e = env({ inApp: true, native: vi.fn(async () => false) });
    expect(await showNotification(frame, () => undefined, e)).toBe("failed");
  });

  test("in a browser, permission decides", async () => {
    expect(await showNotification(frame, () => undefined, env({ permission: "denied" }))).toBe("no-permission");
    expect(await showNotification(frame, () => undefined, env({ permission: "default" }))).toBe("no-permission");
    expect(await showNotification(frame, () => undefined, env({ permission: null }))).toBe("unsupported");
  });

  test("a browser notification click opens its session", async () => {
    let click: (() => void) | null = null;
    const e = env({
      web: (_title, _body, onClick) => {
        click = onClick;
      },
    });
    const opened: (string | undefined)[] = [];
    expect(await showNotification(frame, (session) => opened.push(session), e)).toBe("shown");
    (click as (() => void) | null)?.();
    expect(opened).toEqual(["session-1"]);
  });
});

describe("notify frame parsing", () => {
  test("a well-formed frame parses, garbage does not", () => {
    expect(parseFrame(JSON.stringify(frame))).toEqual(frame);
    expect(parseFrame(JSON.stringify({ ...frame, kind: "nope" }))).toBeNull();
    expect(parseFrame(JSON.stringify({ ...frame, title: "" }))).toBeNull();
    expect(parseFrame(JSON.stringify({ t: "notify" }))).toBeNull();
  });
});
