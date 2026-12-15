import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { ChainClient } from "../chain.js";
import {
  DEFAULT_VOICE_VIEW,
  loadVoiceSettings,
  voiceSupport,
  type VoiceSettingsView,
} from "../voice.js";

/**
 * Voice settings: read-aloud and dictation switches, plus the optional
 * OpenAI-compatible speech servers behind them. Synced like every setting.
 * Without a server the device's own voice is used where it exists; the
 * page says plainly what this device can and cannot do.
 */
export function VoicePanel({
  client,
  onSaved,
}: {
  client: ChainClient;
  onSaved?: () => void;
}): ReactElement {
  const [draft, setDraft] = useState<VoiceSettingsView>(DEFAULT_VOICE_VIEW);
  const [ttsKey, setTtsKey] = useState("");
  const [sttKey, setSttKey] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [support] = useState(() => voiceSupport());

  const load = useCallback((): void => {
    void loadVoiceSettings(client)
      .then(setDraft)
      .catch(() => setNote("the daemon did not answer"));
  }, [client]);

  useEffect(load, [load]);

  function save(): void {
    const voice: Record<string, unknown> = {
      readAloud: draft.readAloud,
      dictation: draft.dictation,
      ttsBaseUrl: draft.ttsBaseUrl.trim(),
      ttsModel: draft.ttsModel.trim(),
      ttsVoice: draft.ttsVoice.trim(),
      sttBaseUrl: draft.sttBaseUrl.trim(),
      sttModel: draft.sttModel.trim(),
    };
    // An untouched key field keeps the stored key; typing replaces it.
    if (ttsKey.length > 0) voice["ttsApiKey"] = ttsKey;
    if (sttKey.length > 0) voice["sttApiKey"] = sttKey;
    void client
      .request<{ ok?: boolean; error?: string; voice?: VoiceSettingsView }>("voice_settings", { voice })
      .then((answer) => {
        if (answer.ok === true && answer.voice !== undefined) {
          setDraft(answer.voice);
          setTtsKey("");
          setSttKey("");
          setNote("saved — voice settings sync to every device");
          onSaved?.();
        } else {
          setNote(answer.error ?? "the change did not stick");
        }
      })
      .catch(() => setNote("the change did not stick"));
  }

  const text = (label: string, key: keyof VoiceSettingsView, placeholder: string): ReactElement => (
    <label>
      {label}
      <input
        className="panel__input"
        aria-label={label}
        placeholder={placeholder}
        value={String(draft[key])}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setDraft((value) => ({ ...value, [key]: event.target.value }))}
      />
    </label>
  );

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Voice</h2>
      </header>
      <p className="panel__sub">
        Read answers aloud and dictate messages. With no speech server, this device's own voice is used
        where it exists: synthesis {support.synthesis ? "available" : "not available here"}, recognition{" "}
        {support.recognition ? "available" : "not available here"}, microphone recording{" "}
        {support.recording ? "available" : "not available here"}.
      </p>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
      <div className="panel__form">
        <label className="toolrow__toggle">
          <input
            type="checkbox"
            checked={draft.readAloud}
            onChange={() => setDraft((value) => ({ ...value, readAloud: !value.readAloud }))}
          />
          Read aloud button on answers
        </label>
        <label className="toolrow__toggle">
          <input
            type="checkbox"
            checked={draft.dictation}
            onChange={() => setDraft((value) => ({ ...value, dictation: !value.dictation }))}
          />
          Dictation microphone in the composer
        </label>
        <h3 className="panel__title">Speech server (optional)</h3>
        <p className="panel__intro">
          An OpenAI-compatible server — a local Kokoro/Whisper, or a hosted one. Leave empty to use the
          device voice.
        </p>
        {text("Text-to-speech URL", "ttsBaseUrl", "http://127.0.0.1:8080/v1")}
        {text("Text-to-speech model", "ttsModel", "kokoro")}
        {text("Voice name", "ttsVoice", "af_heart")}
        <label>
          Text-to-speech key{draft.ttsKeySet ? " (one is set)" : ""}
          <input
            className="panel__input"
            type="password"
            aria-label="Text-to-speech key"
            placeholder={draft.ttsKeySet ? "unchanged" : "only if the server needs one"}
            value={ttsKey}
            autoComplete="off"
            onChange={(event) => setTtsKey(event.target.value)}
          />
        </label>
        {text("Speech-to-text URL", "sttBaseUrl", "http://127.0.0.1:8080/v1")}
        {text("Speech-to-text model", "sttModel", "whisper-1")}
        <label>
          Speech-to-text key{draft.sttKeySet ? " (one is set)" : ""}
          <input
            className="panel__input"
            type="password"
            aria-label="Speech-to-text key"
            placeholder={draft.sttKeySet ? "unchanged" : "only if the server needs one"}
            value={sttKey}
            autoComplete="off"
            onChange={(event) => setSttKey(event.target.value)}
          />
        </label>
        <button type="button" className="panel__cta" onClick={save}>
          Save voice settings
        </button>
      </div>
    </section>
  );
}

export default VoicePanel;
