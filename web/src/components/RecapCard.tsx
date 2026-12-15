import type { ReactElement } from "react";
import type { SessionRecap } from "../recap.js";

/**
 * The session recap card (C06): what happened in this chat, folded from
 * the chain on this device. No model call and no stored state — the same
 * events give every device the same recap.
 */

function when(ts: number | null): string | null {
  if (ts === null) return null;
  return new Date(ts).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function RecapCard({
  recap,
  onClose,
}: {
  recap: SessionRecap;
  onClose: () => void;
}): ReactElement {
  const started = when(recap.firstAt);
  const ended = when(recap.lastAt);
  return (
    <section className="panel" aria-label="Session recap" style={{ margin: "8px 0" }}>
      <header className="panel__head">
        <h2 className="panel__title">Recap</h2>
        <button type="button" className="panel__secondary" onClick={onClose}>
          Close recap
        </button>
      </header>
      <p className="panel__sub" role="status">
        {String(recap.userMessages)} message{recap.userMessages === 1 ? "" : "s"} from you,{" "}
        {String(recap.assistantMessages)} answer{recap.assistantMessages === 1 ? "" : "s"}
        {started !== null ? ` · ${started}` : ""}
        {ended !== null && ended !== started ? ` → ${ended}` : ""}
        {recap.failures > 0
          ? ` · ${String(recap.failures)} failure${recap.failures === 1 ? "" : "s"} along the way`
          : ""}
      </p>
      {recap.summary !== null ? <p className="panel__sub">{recap.summary}</p> : null}
      {recap.topics.length > 0 ? (
        <>
          <p className="panel__sub">You asked about:</p>
          <ul className="md__list">
            {recap.topics.map((topic) => (
              <li key={topic}>{topic}</li>
            ))}
          </ul>
        </>
      ) : null}
      {recap.tools.length > 0 ? (
        <p className="panel__sub">
          Tools used:{" "}
          {recap.tools.map((tool) => `${tool.name} ×${String(tool.count)}`).join(", ")}
        </p>
      ) : null}
      {recap.lastAnswer !== null ? (
        <p className="panel__sub">Where it left off: {recap.lastAnswer}</p>
      ) : null}
    </section>
  );
}
