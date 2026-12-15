import { useCallback, useEffect, useRef, useState } from "react";

import type { ChainClient } from "./chain.js";
import {
  DEFAULT_VOICE_VIEW,
  dictationAvailable,
  loadVoiceSettings,
  readAloudAvailable,
  speakAloud,
  startDictation,
  stopSpeaking,
  voiceSupport,
  type VoiceSettingsView,
  type VoiceSupport,
} from "./voice.js";

/**
 * Voice state for the app shell: the synced settings (loaded once the chain
 * is open), whether dictation is recording, and which answer is being read
 * aloud. Errors surface through `onNotice`, the app's one notice line.
 */
export interface Voice {
  settings: VoiceSettingsView;
  support: VoiceSupport;
  canDictate: boolean;
  canReadAloud: boolean;
  recording: boolean;
  /** The text currently being read aloud, or null. */
  speaking: string | null;
  toggleRecord: (onText: (text: string) => void) => void;
  toggleReadAloud: (text: string) => void;
  refresh: () => void;
}

export function useVoice(
  client: ChainClient,
  chain: string | null,
  onNotice: (message: string | null) => void,
): Voice {
  const [settings, setSettings] = useState<VoiceSettingsView>(DEFAULT_VOICE_VIEW);
  const [support] = useState<VoiceSupport>(() => voiceSupport());
  const [recording, setRecording] = useState(false);
  const [speaking, setSpeaking] = useState<string | null>(null);
  const stopDictation = useRef<(() => void) | null>(null);

  const refresh = useCallback((): void => {
    void loadVoiceSettings(client)
      .then(setSettings)
      .catch(() => undefined);
  }, [client]);

  useEffect(() => {
    if (chain !== null) refresh();
  }, [chain, refresh]);

  const toggleRecord = useCallback(
    (onText: (text: string) => void): void => {
      if (stopDictation.current !== null) {
        stopDictation.current();
        return;
      }
      const stop = startDictation(client, settings, {
        onText,
        onError: (message) => onNotice(message),
        onEnd: () => {
          stopDictation.current = null;
          setRecording(false);
        },
      });
      if (stop === null) {
        onNotice("Dictation is not available on this device. Set up a speech server in Settings → Voice.");
        return;
      }
      stopDictation.current = stop;
      setRecording(true);
    },
    [client, settings, onNotice],
  );

  const toggleReadAloud = useCallback(
    (text: string): void => {
      if (speaking === text) {
        stopSpeaking();
        setSpeaking(null);
        return;
      }
      setSpeaking(text);
      void speakAloud(text, client, settings)
        .catch((error: unknown) =>
          onNotice(error instanceof Error ? error.message : "read-aloud failed"),
        )
        .finally(() => setSpeaking((current) => (current === text ? null : current)));
    },
    [client, settings, speaking, onNotice],
  );

  return {
    settings,
    support,
    canDictate: dictationAvailable(settings, support),
    canReadAloud: readAloudAvailable(settings, support),
    recording,
    speaking,
    toggleRecord,
    toggleReadAloud,
    refresh,
  };
}
