import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/** Dark, light, or follow the operating system. A setting, so it travels. */
export function AppearancePage({
  client,
  current,
}: {
  client: ChainClient;
  current: "dark" | "light" | "system";
}): ReactElement {
  const [choice, setChoice] = useState<"dark" | "light" | "system">(current);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => setChoice(current), [current]);

  const pick = (value: "dark" | "light" | "system"): void => {
    setChoice(value);
    setStatus(null);
    client
      .request<{ ok?: boolean; theme?: string; error?: string }>("theme_set", { theme: value })
      .then((reply) => {
        if (reply.ok === false) setStatus(reply.error ?? "could not save the theme");
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "could not save the theme"));
  };

  const options: readonly { value: "dark" | "light" | "system"; label: string; hint: string }[] = [
    { value: "system", label: "System", hint: "follow the operating system" },
    { value: "dark", label: "Dark", hint: "the one this app shipped with" },
    { value: "light", label: "Light", hint: "for daylight and projectors" },
  ];

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Appearance</h2>
      </header>
      <p className="panel__sub">The choice travels with the chain: every device of yours looks the same.</p>
      <ul className="panel__list">
        {options.map((option) => (
          <li key={option.value} className="panel__item appearance__row">
            <span className="panel__path">{option.label}</span>
            <span className="panel__src">
              {option.hint}
              {choice === option.value ? " · selected" : ""}
            </span>
            <button
              type="button"
              className="panel__secondary"
              disabled={choice === option.value}
              onClick={() => pick(option.value)}
            >
              Use
            </button>
          </li>
        ))}
      </ul>
      {status !== null ? <p className="panel__sub">{status}</p> : null}
    </section>
  );
}
