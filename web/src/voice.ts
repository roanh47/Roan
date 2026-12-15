import type { ChainClient } from "./chain.js";

/**
 * Voice in the app: read answers aloud, dictate into the composer.
 *
 * Two routes each way. When a speech server is configured in Settings →
 * Voice, the daemon does the work (`tts_speak` / `stt_transcribe`) and the
 * app only plays or records. Without one, the device's own speech
 * synthesis / recognition is used where the platform offers it. Where
 * neither exists the controls say so instead of pretending.
 *
 * Real microphone, speaker and permission behaviour is device territory:
 * the logic here is tested with mocks, the hardware is not.
 */

export interface VoiceSettingsView {
  readAloud: boolean;
  dictation: boolean;
  ttsBaseUrl: string;
  ttsModel: string;
  ttsVoice: string;
  sttBaseUrl: string;
  sttModel: string;
  ttsKeySet: boolean;
  sttKeySet: boolean;
  ttsConfigured: boolean;
  sttConfigured: boolean;
}

export const DEFAULT_VOICE_VIEW: VoiceSettingsView = {
  readAloud: true,
  dictation: true,
  ttsBaseUrl: "",
  ttsModel: "",
  ttsVoice: "",
  sttBaseUrl: "",
  sttModel: "",
  ttsKeySet: false,
  sttKeySet: false,
  ttsConfigured: false,
  sttConfigured: false,
};

interface VoiceSettingsReply {
  ok?: boolean;
  voice?: VoiceSettingsView;
}

export async function loadVoiceSettings(client: ChainClient): Promise<VoiceSettingsView> {
  const answer = await client.request<VoiceSettingsReply>("voice_settings");
  return answer.voice ?? DEFAULT_VOICE_VIEW;
}

/** What this device itself can do, for honest unsupported states. */
export interface VoiceSupport {
  synthesis: boolean;
  recognition: boolean;
  recording: boolean;
}

interface RecognitionResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}

export interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type RecognitionCtor = new () => RecognitionLike;

function recognitionCtor(): RecognitionCtor | null {
  const scope = globalThis as unknown as Record<string, unknown>;
  const ctor = scope["SpeechRecognition"] ?? scope["webkitSpeechRecognition"];
  return typeof ctor === "function" ? (ctor as RecognitionCtor) : null;
}

export function voiceSupport(): VoiceSupport {
  const scope = globalThis as unknown as Record<string, unknown>;
  return {
    synthesis: typeof scope["speechSynthesis"] === "object" && scope["speechSynthesis"] !== null,
    recognition: recognitionCtor() !== null,
    recording:
      typeof scope["MediaRecorder"] === "function" &&
      typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia !== undefined,
  };
}

/** Dictation can work here: a configured server to send audio to, or recognition. */
export function dictationAvailable(settings: VoiceSettingsView, support: VoiceSupport): boolean {
  if (!settings.dictation) return false;
  return support.recognition || (settings.sttConfigured && support.recording);
}

export function readAloudAvailable(settings: VoiceSettingsView, support: VoiceSupport): boolean {
  if (!settings.readAloud) return false;
  return settings.ttsConfigured || support.synthesis;
}

/** Strips markdown noise so the voice does not read punctuation soup. */
export function speakableText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " code block omitted. ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface TtsReply {
  ok?: boolean;
  error?: string;
  unconfigured?: boolean;
  clips?: readonly { mime: string; data: string }[];
}

export interface SpeakDeps {
  /** Plays one base64 clip; resolves when it ends. */
  playClip?: (mime: string, data: string) => Promise<void>;
  /** Device synthesis; resolves when done. */
  synthesise?: (text: string) => Promise<void>;
}

function defaultPlayClip(mime: string, data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const audio = new Audio(`data:${mime};base64,${data}`);
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error("the audio clip could not be played"));
    void audio.play().catch(reject);
  });
}

function defaultSynthesise(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const synth = globalThis.speechSynthesis;
    if (synth === undefined) {
      reject(new Error("this device has no speech synthesis"));
      return;
    }
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onend = () => resolve();
    utterance.onerror = () => reject(new Error("speech synthesis failed"));
    synth.speak(utterance);
  });
}

/**
 * Reads text aloud: configured server first, device voice as fallback.
 * Returns which route spoke. Throws with the reason when neither can.
 */
export async function speakAloud(
  text: string,
  client: ChainClient,
  settings: VoiceSettingsView,
  deps: SpeakDeps = {},
): Promise<"server" | "device"> {
  const spoken = speakableText(text);
  if (spoken.length === 0) throw new Error("nothing to read aloud");
  if (!settings.readAloud) throw new Error("read-aloud is turned off in Settings → Voice");
  if (settings.ttsConfigured) {
    const answer = await client.request<TtsReply>("tts_speak", { text: spoken });
    if (answer.ok === true && answer.clips !== undefined && answer.clips.length > 0) {
      const play = deps.playClip ?? defaultPlayClip;
      for (const clip of answer.clips) await play(clip.mime, clip.data);
      return "server";
    }
    if (answer.unconfigured !== true) {
      throw new Error(answer.error ?? "the speech server did not answer");
    }
  }
  const synthesise = deps.synthesise ?? defaultSynthesise;
  await synthesise(spoken);
  return "device";
}

/** Stops device synthesis. Server clips end on their own or with the page. */
export function stopSpeaking(): void {
  globalThis.speechSynthesis?.cancel();
}

export interface DictationHandlers {
  onText: (text: string) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}

interface SttReply {
  ok?: boolean;
  error?: string;
  unconfigured?: boolean;
  text?: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  });
}

/**
 * Starts dictation and returns its stop function, or null when this device
 * cannot dictate (the caller shows the unsupported state). A configured
 * STT server wins over device recognition: record, send, transcribe.
 */
export function startDictation(
  client: ChainClient,
  settings: VoiceSettingsView,
  handlers: DictationHandlers,
): (() => void) | null {
  if (!settings.dictation) return null;
  const support = voiceSupport();

  if (settings.sttConfigured && support.recording) {
    let recorder: MediaRecorder | null = null;
    let stream: MediaStream | null = null;
    const chunks: Blob[] = [];
    let stopped = false;
    void navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((opened) => {
        stream = opened;
        if (stopped) {
          opened.getTracks().forEach((track) => track.stop());
          handlers.onEnd();
          return;
        }
        recorder = new MediaRecorder(opened);
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunks.push(event.data);
        };
        recorder.onstop = () => {
          stream?.getTracks().forEach((track) => track.stop());
          const mime = recorder?.mimeType || "audio/webm";
          const blob = new Blob(chunks, { type: mime });
          void blobToBase64(blob)
            .then((data) => client.request<SttReply>("stt_transcribe", { mime, data }))
            .then((answer) => {
              if (answer.ok === true && answer.text !== undefined) handlers.onText(answer.text);
              else handlers.onError(answer.error ?? "transcription failed");
            })
            .catch((error: unknown) =>
              handlers.onError(error instanceof Error ? error.message : "transcription failed"),
            )
            .finally(() => handlers.onEnd());
        };
        recorder.start();
      })
      .catch((error: unknown) => {
        handlers.onError(
          error instanceof Error ? `microphone: ${error.message}` : "microphone permission was refused",
        );
        handlers.onEnd();
      });
    return () => {
      stopped = true;
      if (recorder !== null && recorder.state !== "inactive") recorder.stop();
      else if (stream === null) handlers.onEnd();
    };
  }

  const Ctor = recognitionCtor();
  if (Ctor === null) return null;
  const recognition = new Ctor();
  recognition.interimResults = false;
  recognition.continuous = false;
  recognition.onresult = (event) => {
    let text = "";
    for (let i = 0; i < event.results.length; i++) {
      const result = event.results[i];
      if (result?.isFinal) text += result[0]?.transcript ?? "";
    }
    if (text.trim().length > 0) handlers.onText(text.trim());
  };
  recognition.onerror = (event) => {
    handlers.onError(`dictation failed${event.error !== undefined ? `: ${event.error}` : ""}`);
  };
  recognition.onend = () => handlers.onEnd();
  recognition.start();
  return () => recognition.stop();
}
