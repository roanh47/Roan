import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";

import { handleVoiceRequest, speechChunks } from "./voice-frames.js";
import { DEFAULT_VOICE_SETTINGS, type VoiceSettings } from "./voice-settings.js";

/** A mock OpenAI-compatible speech server: no key, no real provider. */
let server: Server;
let baseUrl = "";
const seen: string[] = [];

before(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method ?? ""} ${req.url ?? ""}`);
    req.resume();
    req.on("end", () => {
      if (req.url === "/v1/audio/speech") {
        res.writeHead(200, { "content-type": "audio/mpeg" });
        res.end(Buffer.from([0xff, 0xfb, 1, 2, 3]));
      } else if (req.url === "/v1/audio/transcriptions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ text: "hello from the mock" }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  baseUrl = `http://127.0.0.1:${String(address.port)}/v1`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function voice(patch: Partial<VoiceSettings>): VoiceSettings {
  return { ...DEFAULT_VOICE_SETTINGS, ...patch };
}

describe("voice frames", () => {
  it("unconfigured speech says so, so the app can fall back to the device", async () => {
    const speak = await handleVoiceRequest("tts_speak", { text: "hi" }, voice({}));
    assert.equal(speak?.ok, false);
    assert.equal(speak?.unconfigured, true);
    const hear = await handleVoiceRequest(
      "stt_transcribe",
      { mime: "audio/webm", data: Buffer.from("x").toString("base64") },
      voice({}),
    );
    assert.equal(hear?.unconfigured, true);
  });

  it("toggles are enforced by the daemon, not only hidden in the UI", async () => {
    const speak = await handleVoiceRequest(
      "tts_speak",
      { text: "hi" },
      voice({ readAloud: false, ttsBaseUrl: baseUrl, ttsModel: "mock-tts" }),
    );
    assert.match(speak?.error ?? "", /turned off/);
    const hear = await handleVoiceRequest(
      "stt_transcribe",
      { mime: "audio/webm", data: "eA==" },
      voice({ dictation: false, sttBaseUrl: baseUrl, sttModel: "mock-stt" }),
    );
    assert.match(hear?.error ?? "", /turned off/);
  });

  it("tts_speak returns audio clips from the configured server", async () => {
    const answer = await handleVoiceRequest(
      "tts_speak",
      { text: "Read this aloud." },
      voice({ ttsBaseUrl: baseUrl, ttsModel: "mock-tts" }),
    );
    assert.equal(answer?.ok, true, answer?.error ?? "");
    assert.equal(answer?.clips?.length, 1);
    assert.equal(answer?.clips?.[0]?.mime, "audio/mpeg");
    assert.ok((answer?.clips?.[0]?.data.length ?? 0) > 0);
    assert.ok(seen.includes("POST /v1/audio/speech"));
  });

  it("stt_transcribe returns the transcript from the configured server", async () => {
    const answer = await handleVoiceRequest(
      "stt_transcribe",
      { mime: "audio/webm", data: Buffer.from("fake-audio").toString("base64") },
      voice({ sttBaseUrl: baseUrl, sttModel: "mock-stt" }),
    );
    assert.equal(answer?.ok, true, answer?.error ?? "");
    assert.equal(answer?.text, "hello from the mock");
    assert.ok(seen.includes("POST /v1/audio/transcriptions"));
  });

  it("rejects non-audio and empty recordings before any server call", async () => {
    const configured = voice({ sttBaseUrl: baseUrl, sttModel: "mock-stt" });
    const bad = await handleVoiceRequest("stt_transcribe", { mime: "text/plain", data: "eA==" }, configured);
    assert.match(bad?.error ?? "", /not audio/);
    const empty = await handleVoiceRequest("stt_transcribe", { mime: "audio/webm", data: "" }, configured);
    assert.match(empty?.error ?? "", /empty/);
  });

  it("unknown kinds are not voice frames", async () => {
    assert.equal(await handleVoiceRequest("tools_list", {}, voice({})), null);
  });

  it("speechChunks splits long replies at sentence boundaries", () => {
    const text = `${"One sentence here. ".repeat(400)}Tail.`;
    const chunks = speechChunks(text, 500);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 500));
    assert.deepEqual(speechChunks("  "), []);
    assert.deepEqual(speechChunks("short"), ["short"]);
  });
});
