import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChainClient } from "./chain.js";
import {
  DEFAULT_VOICE_VIEW,
  dictationAvailable,
  readAloudAvailable,
  speakAloud,
  speakableText,
  startDictation,
  type VoiceSettingsView,
} from "./voice.js";

function settings(patch: Partial<VoiceSettingsView>): VoiceSettingsView {
  return { ...DEFAULT_VOICE_VIEW, ...patch };
}

function clientWith(answer: unknown): ChainClient {
  return { request: vi.fn(async () => answer) } as unknown as ChainClient;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("speakableText", () => {
  it("strips markdown and code blocks", () => {
    expect(speakableText("# Title\n\nSome **bold** `code` and [a link](http://x).\n\n```js\nsecret()\n```")).toBe(
      "Title Some bold code and a link. code block omitted.",
    );
  });
});

describe("availability", () => {
  const none = { synthesis: false, recognition: false, recording: false };
  const device = { synthesis: true, recognition: true, recording: true };

  it("read-aloud needs the toggle and a route", () => {
    expect(readAloudAvailable(settings({}), none)).toBe(false);
    expect(readAloudAvailable(settings({}), device)).toBe(true);
    expect(readAloudAvailable(settings({ ttsConfigured: true }), none)).toBe(true);
    expect(readAloudAvailable(settings({ readAloud: false }), device)).toBe(false);
  });

  it("dictation needs recognition or a server plus recording", () => {
    expect(dictationAvailable(settings({}), none)).toBe(false);
    expect(dictationAvailable(settings({}), device)).toBe(true);
    expect(
      dictationAvailable(settings({ sttConfigured: true }), { ...none, recording: true }),
    ).toBe(true);
    expect(dictationAvailable(settings({ sttConfigured: true }), none)).toBe(false);
    expect(dictationAvailable(settings({ dictation: false }), device)).toBe(false);
  });
});

describe("speakAloud", () => {
  it("plays server clips when a TTS server is configured", async () => {
    const played: string[] = [];
    const client = clientWith({ ok: true, clips: [{ mime: "audio/mpeg", data: "AA==" }] });
    const via = await speakAloud("Hello **there**.", client, settings({ ttsConfigured: true }), {
      playClip: async (mime) => {
        played.push(mime);
      },
    });
    expect(via).toBe("server");
    expect(played).toEqual(["audio/mpeg"]);
  });

  it("falls back to device synthesis when unconfigured", async () => {
    const spoken: string[] = [];
    const via = await speakAloud("Hello.", clientWith({}), settings({}), {
      synthesise: async (text) => {
        spoken.push(text);
      },
    });
    expect(via).toBe("device");
    expect(spoken).toEqual(["Hello."]);
  });

  it("a configured server error is reported, not silently swapped", async () => {
    const client = clientWith({ ok: false, error: "speech output: cannot reach the server" });
    await expect(
      speakAloud("Hello.", client, settings({ ttsConfigured: true }), {
        synthesise: async () => undefined,
      }),
    ).rejects.toThrow(/cannot reach/);
  });

  it("the toggle off refuses before any route", async () => {
    await expect(
      speakAloud("Hello.", clientWith({}), settings({ readAloud: false }), {
        synthesise: async () => undefined,
      }),
    ).rejects.toThrow(/turned off/);
  });
});

describe("startDictation", () => {
  it("returns null when the device cannot dictate", () => {
    const stop = startDictation(clientWith({}), settings({}), {
      onText: () => undefined,
      onError: () => undefined,
      onEnd: () => undefined,
    });
    expect(stop).toBeNull();
  });

  it("device recognition delivers the final transcript", () => {
    class FakeRecognition {
      lang = "";
      interimResults = false;
      continuous = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start(): void {
        const result = Object.assign([{ transcript: "dictated words" }], { isFinal: true });
        this.onresult?.({ results: [result] });
        this.onend?.();
      }
      stop(): void {
        this.onend?.();
      }
    }
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const texts: string[] = [];
    let ended = false;
    const stop = startDictation(clientWith({}), settings({}), {
      onText: (text) => texts.push(text),
      onError: () => undefined,
      onEnd: () => {
        ended = true;
      },
    });
    expect(stop).not.toBeNull();
    expect(texts).toEqual(["dictated words"]);
    expect(ended).toBe(true);
  });
});
