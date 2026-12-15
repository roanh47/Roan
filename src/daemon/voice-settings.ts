/**
 * Voice settings: read-aloud and dictation switches plus the optional
 * OpenAI-compatible speech servers behind them.
 *
 * Synced like every setting (rule 9): the switches and the server config —
 * keys included, as with the model key — travel in `config.json`, so setting
 * up speech on the PC sets it up on the phone. Without a server the app
 * falls back to the device's own speech synthesis / recognition where the
 * platform offers them; the toggles turn each direction off entirely.
 */
export interface VoiceSettings {
  /** Show the read-aloud button on assistant messages. */
  readonly readAloud: boolean;
  /** Enable the composer microphone. */
  readonly dictation: boolean;
  /** Text-to-speech server root, e.g. http://127.0.0.1:8080/v1. Empty: device voice. */
  readonly ttsBaseUrl: string;
  readonly ttsModel: string;
  readonly ttsVoice: string;
  readonly ttsApiKey: string;
  /** Speech-to-text server root. Empty: device recognition where available. */
  readonly sttBaseUrl: string;
  readonly sttModel: string;
  readonly sttApiKey: string;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = Object.freeze({
  readAloud: true,
  dictation: true,
  ttsBaseUrl: "",
  ttsModel: "",
  ttsVoice: "",
  ttsApiKey: "",
  sttBaseUrl: "",
  sttModel: "",
  sttApiKey: "",
});

function text(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  return typeof value === "string" ? value.trim() : "";
}

/** Parses an untrusted value; only a literal `false` turns a switch off. */
export function parseVoiceSettings(raw: unknown): VoiceSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DEFAULT_VOICE_SETTINGS;
  }
  const record = raw as Record<string, unknown>;
  return {
    readAloud: record["readAloud"] !== false,
    dictation: record["dictation"] !== false,
    ttsBaseUrl: text(record, "ttsBaseUrl"),
    ttsModel: text(record, "ttsModel"),
    ttsVoice: text(record, "ttsVoice"),
    ttsApiKey: text(record, "ttsApiKey"),
    sttBaseUrl: text(record, "sttBaseUrl"),
    sttModel: text(record, "sttModel"),
    sttApiKey: text(record, "sttApiKey"),
  };
}

/** True when a speech server is configured for that direction. */
export function ttsConfigured(voice: VoiceSettings): boolean {
  return voice.ttsBaseUrl.length > 0 && voice.ttsModel.length > 0;
}

export function sttConfigured(voice: VoiceSettings): boolean {
  return voice.sttBaseUrl.length > 0 && voice.sttModel.length > 0;
}

/** What the app may see: everything except the keys themselves. */
export function publicVoiceSettings(voice: VoiceSettings): Record<string, unknown> {
  const { ttsApiKey, sttApiKey, ...rest } = voice;
  return {
    ...rest,
    ttsKeySet: ttsApiKey.length > 0,
    sttKeySet: sttApiKey.length > 0,
    ttsConfigured: ttsConfigured(voice),
    sttConfigured: sttConfigured(voice),
  };
}
