import { createSttRegistry } from "../stt/bundled.js";
import { transcribeWith, MAX_AUDIO_BYTES } from "../stt/provider.js";
import { createTtsRegistry } from "../voice/bundled.js";
import { speakWith, MAX_SPEECH_CHARS } from "../voice/tts.js";
import { sttConfigured, ttsConfigured, type VoiceSettings } from "./voice-settings.js";

/**
 * The speech frames between app and daemon: `tts_speak` and
 * `stt_transcribe`.
 *
 * The daemon owns the provider registries and the synced voice settings
 * (server url, model, key), so the app never holds a speech key and every
 * device speaks through the same configured server. When no server is
 * configured the reply says `unconfigured: true` and the app falls back to
 * the device's own speech synthesis / recognition. The toggles are enforced
 * here too, not only hidden in the UI.
 */

const ttsRegistry = createTtsRegistry();
const sttRegistry = createSttRegistry();

export interface VoiceReply {
  readonly ok: boolean;
  readonly error?: string;
  /** No speech server configured: the app should use the device voice. */
  readonly unconfigured?: boolean;
  /** tts_speak: audio clips in order, base64. Long replies are split. */
  readonly clips?: readonly { readonly mime: string; readonly data: string }[];
  /** stt_transcribe: the transcript. */
  readonly text?: string;
}

/** Splits text into speakable chunks at sentence/word boundaries. */
export function speechChunks(text: string, limit = MAX_SPEECH_CHARS): string[] {
  const clean = text.trim();
  if (clean.length === 0) return [];
  if (clean.length <= limit) return [clean];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(
      window.lastIndexOf(". "),
      window.lastIndexOf("! "),
      window.lastIndexOf("? "),
      window.lastIndexOf("\n"),
      window.lastIndexOf(" "),
    );
    const at = cut > limit / 2 ? cut + 1 : limit;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks.filter((chunk) => chunk.length > 0);
}

async function speak(text: string, voice: VoiceSettings): Promise<VoiceReply> {
  if (!voice.readAloud) return { ok: false, error: "read-aloud is turned off in Settings → Voice" };
  if (!ttsConfigured(voice)) {
    return { ok: false, unconfigured: true, error: "no text-to-speech server is configured" };
  }
  const config = {
    baseUrl: voice.ttsBaseUrl,
    model: voice.ttsModel,
    ...(voice.ttsVoice.length > 0 ? { voice: voice.ttsVoice } : {}),
    ...(voice.ttsApiKey.length > 0 ? { apiKey: voice.ttsApiKey } : {}),
  };
  const picked = ttsRegistry.candidates(config);
  if ("error" in picked) return { ok: false, unconfigured: true, error: picked.error };
  const provider = picked.providers[0];
  if (provider === undefined) return { ok: false, unconfigured: true, error: "no text-to-speech provider" };
  const clips: { mime: string; data: string }[] = [];
  for (const chunk of speechChunks(text)) {
    const audio = await speakWith(provider, chunk, config);
    clips.push({ mime: audio.mime, data: Buffer.from(audio.bytes).toString("base64") });
  }
  if (clips.length === 0) return { ok: false, error: "nothing to read aloud" };
  return { ok: true, clips };
}

async function transcribe(mime: string, data: string, voice: VoiceSettings): Promise<VoiceReply> {
  if (!voice.dictation) return { ok: false, error: "dictation is turned off in Settings → Voice" };
  if (!sttConfigured(voice)) {
    return { ok: false, unconfigured: true, error: "no speech-to-text server is configured" };
  }
  if (!mime.toLowerCase().startsWith("audio/")) {
    return { ok: false, error: `speech input: not audio (mime "${mime}")` };
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.byteLength === 0) return { ok: false, error: "speech input: the recording is empty" };
  if (bytes.byteLength > MAX_AUDIO_BYTES) {
    return { ok: false, error: "speech input: the recording is too large — record a shorter message" };
  }
  const config = {
    baseUrl: voice.sttBaseUrl,
    model: voice.sttModel,
    ...(voice.sttApiKey.length > 0 ? { apiKey: voice.sttApiKey } : {}),
  };
  const picked = sttRegistry.candidates(config);
  if ("error" in picked) return { ok: false, unconfigured: true, error: picked.error };
  const provider = picked.providers[0];
  if (provider === undefined) return { ok: false, unconfigured: true, error: "no speech-to-text provider" };
  const text = await transcribeWith(provider, { mime, bytes: new Uint8Array(bytes) }, config);
  return { ok: true, text };
}

/** Handles a voice frame, or returns null when the kind is not voice. */
export async function handleVoiceRequest(
  kind: string,
  data: Record<string, unknown>,
  voice: VoiceSettings,
): Promise<VoiceReply | null> {
  try {
    if (kind === "tts_speak") {
      const text = typeof data["text"] === "string" ? data["text"] : "";
      if (text.trim().length === 0) return { ok: false, error: "nothing to read aloud" };
      return await speak(text, voice);
    }
    if (kind === "stt_transcribe") {
      const mime = typeof data["mime"] === "string" ? data["mime"] : "";
      const audio = typeof data["data"] === "string" ? data["data"] : "";
      return await transcribe(mime, audio, voice);
    }
    return null;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
