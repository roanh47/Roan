import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { ACCENTS, FONT_SIZES, THEMES, applyAppearance } from "../appearance.js";
import type { AccentSetting, FontSizeSetting, ThemeSetting } from "../appearance.js";
import { CATPPUCCIN, catppuccinVars } from "../catppuccin.js";
import type { ChainClient } from "../chain.js";

interface AppearanceReply {
  ok?: boolean;
  theme?: ThemeSetting;
  fontSize?: FontSizeSetting;
  accent?: AccentSetting;
  error?: string;
}

/**
 * Catppuccin only: four flavours, fourteen accents, text size. All three
 * are synced settings — set them on the phone and the PC follows. Picking
 * previews live on the whole app immediately; the daemon answer (and the
 * state frame behind it) is the stored truth, and a refused save rolls
 * the preview back.
 */
export function AppearancePage({
  client,
  current,
  fontSize,
  accent,
}: {
  client: ChainClient;
  current: ThemeSetting;
  fontSize: FontSizeSetting;
  accent: AccentSetting;
}): ReactElement {
  const [choice, setChoice] = useState<ThemeSetting>(current);
  const [size, setSize] = useState<FontSizeSetting>(fontSize);
  const [accentChoice, setAccentChoice] = useState<AccentSetting>(accent);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => setChoice(current), [current]);
  useEffect(() => setSize(fontSize), [fontSize]);
  useEffect(() => setAccentChoice(accent), [accent]);

  const rollback = (): void => {
    setChoice(current);
    setSize(fontSize);
    setAccentChoice(accent);
    applyAppearance(document.documentElement, fontSize, accent, current);
  };

  const save = (patch: { theme?: ThemeSetting; fontSize?: FontSizeSetting; accent?: AccentSetting }): void => {
    setStatus(null);
    // Live preview: the whole app wears the pick before the daemon answers.
    applyAppearance(
      document.documentElement,
      patch.fontSize ?? size,
      patch.accent ?? accentChoice,
      patch.theme ?? choice,
    );
    client
      .request<AppearanceReply>("appearance_set", patch)
      .then((reply) => {
        if (reply.ok === false) {
          setStatus(reply.error ?? "could not save the appearance");
          rollback();
        }
      })
      .catch((cause: unknown) => {
        setStatus(cause instanceof Error ? cause.message : "could not save the appearance");
        rollback();
      });
  };

  const previewVars = catppuccinVars(choice, accentChoice);

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Appearance</h2>
      </header>
      <p className="panel__sub">
        Catppuccin only. These choices travel with the chain: every device of yours looks the same.
      </p>

      <div
        className="appearance__preview"
        aria-label="Appearance preview"
        style={{
          background: previewVars["--bg"],
          color: previewVars["--fg"],
          borderColor: previewVars["--line-soft"],
        }}
      >
        <span
          className="appearance__preview-in"
          style={{ background: previewVars["--bubble-in"], color: previewVars["--bubble-in-ink"] }}
        >
          Roan, in Catppuccin
        </span>
        <span
          className="appearance__preview-out"
          style={{ background: previewVars["--bubble-out"], color: previewVars["--bubble-out-ink"] }}
        >
          Mocha with pink, please
        </span>
      </div>

      <h3 className="panel__subtitle">Catppuccin flavour</h3>
      <div className="appearance__flavors" role="radiogroup" aria-label="Catppuccin flavour">
        {THEMES.map((option) => {
          const palette = CATPPUCCIN[option.value];
          const selected = choice === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`Use Catppuccin ${option.label} flavour`}
              className={selected ? "appearance__flavor appearance__flavor--selected" : "appearance__flavor"}
              style={{ background: palette["base"], color: palette["text"], borderColor: palette["surface1"] }}
              onClick={() => {
                setChoice(option.value);
                save({ theme: option.value });
              }}
            >
              <span className="appearance__flavorname">{option.label}</span>
              <span className="appearance__flavorhint" style={{ color: palette["subtext1"] }}>
                {option.hint}
                {selected ? " · selected" : ""}
              </span>
              <span className="appearance__flavordots" aria-hidden="true">
                {["pink", "mauve", "blue", "green", "peach"].map((name) => (
                  <span key={name} style={{ background: palette[name] }} />
                ))}
              </span>
            </button>
          );
        })}
      </div>

      <h3 className="panel__subtitle">Accent colour</h3>
      <div className="appearance__accents" role="radiogroup" aria-label="Catppuccin accent colour">
        {ACCENTS.map((option) => {
          const selected = accentChoice === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`Use Catppuccin ${option.label} accent`}
              className={selected ? "appearance__accent appearance__accent--selected" : "appearance__accent"}
              onClick={() => {
                setAccentChoice(option.value);
                save({ accent: option.value });
              }}
            >
              <span
                className="appearance__swatch"
                style={{ background: CATPPUCCIN[choice][option.value] }}
                aria-hidden="true"
              />
              {option.label}
            </button>
          );
        })}
      </div>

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
      {status !== null ? <p className="panel__sub" role="status">{status}</p> : null}
    </section>
  );
}
