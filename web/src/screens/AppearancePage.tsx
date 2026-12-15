import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { ACCENTS, FONT_SIZES } from "../appearance.js";
import type { AccentSetting, FontSizeSetting } from "../appearance.js";
import type { ChainClient } from "../chain.js";

type Theme = "dark" | "light" | "system";

interface AppearanceReply {
  ok?: boolean;
  theme?: Theme;
  fontSize?: FontSizeSetting;
  accent?: AccentSetting;
  error?: string;
}

/**
 * How the app looks: theme, text size and accent colour. All three are
 * settings, so they travel with the chain — set them on the phone and the
 * PC follows. The daemon answers with the stored values and the state
 * frame carries them to every screen; the local state here only keeps the
 * pressed button honest while the answer is in flight.
 */
export function AppearancePage({
  client,
  current,
  fontSize,
  accent,
}: {
  client: ChainClient;
  current: Theme;
  fontSize: FontSizeSetting;
  accent: AccentSetting;
}): ReactElement {
  const [choice, setChoice] = useState<Theme>(current);
  const [size, setSize] = useState<FontSizeSetting>(fontSize);
  const [accentChoice, setAccentChoice] = useState<AccentSetting>(accent);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => setChoice(current), [current]);
  useEffect(() => setSize(fontSize), [fontSize]);
  useEffect(() => setAccentChoice(accent), [accent]);

  const save = (patch: { theme?: Theme; fontSize?: FontSizeSetting; accent?: AccentSetting }): void => {
    setStatus(null);
    client
      .request<AppearanceReply>("appearance_set", patch)
      .then((reply) => {
        if (reply.ok === false) {
          setStatus(reply.error ?? "could not save the appearance");
          setChoice(current);
          setSize(fontSize);
          setAccentChoice(accent);
        }
      })
      .catch((cause: unknown) => {
        setStatus(cause instanceof Error ? cause.message : "could not save the appearance");
        setChoice(current);
        setSize(fontSize);
        setAccentChoice(accent);
      });
  };

  const themes: readonly { value: Theme; label: string; hint: string }[] = [
    { value: "system", label: "System", hint: "follow the operating system" },
    { value: "dark", label: "Dark", hint: "the one this app shipped with" },
    { value: "light", label: "Light", hint: "for daylight and projectors" },
  ];

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Appearance</h2>
      </header>
      <p className="panel__sub">These choices travel with the chain: every device of yours looks the same.</p>

      <h3 className="panel__subtitle">Theme</h3>
      <ul className="panel__list">
        {themes.map((option) => (
          <li key={option.value} className="panel__item appearance__row">
            <span className="panel__path">{option.label}</span>
            <span className="panel__src">
              {option.hint}
              {choice === option.value ? " · selected" : ""}
            </span>
            <button
              type="button"
              className="panel__secondary"
              aria-label={`Use ${option.label.toLowerCase()} theme`}
              disabled={choice === option.value}
              onClick={() => {
                setChoice(option.value);
                save({ theme: option.value });
              }}
            >
              Use
            </button>
          </li>
        ))}
      </ul>

      <h3 className="panel__subtitle">Text size</h3>
      <ul className="panel__list">
        {FONT_SIZES.map((option) => (
          <li key={option.value} className="panel__item appearance__row">
            <span className="panel__path">{option.label}</span>
            <span className="panel__src">
              {option.hint}
              {size === option.value ? " · selected" : ""}
            </span>
            <button
              type="button"
              className="panel__secondary"
              aria-label={`Use ${option.label.toLowerCase()} text`}
              disabled={size === option.value}
              onClick={() => {
                setSize(option.value);
                save({ fontSize: option.value });
              }}
            >
              Use
            </button>
          </li>
        ))}
      </ul>

      <h3 className="panel__subtitle">Accent colour</h3>
      <div className="appearance__accents" role="group" aria-label="Accent colour">
        {ACCENTS.map((option) => (
          <button
            key={option.value}
            type="button"
            className={
              accentChoice === option.value
                ? "appearance__accent appearance__accent--selected"
                : "appearance__accent"
            }
            aria-pressed={accentChoice === option.value}
            onClick={() => {
              setAccentChoice(option.value);
              save({ accent: option.value });
            }}
          >
            <span
              className={`appearance__swatch appearance__swatch--${option.value}`}
              aria-hidden="true"
            />
            {option.label}
          </button>
        ))}
      </div>
      {status !== null ? <p className="panel__sub" role="status">{status}</p> : null}
    </section>
  );
}
