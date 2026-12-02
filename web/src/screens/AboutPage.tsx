import type { ReactElement } from "react";
import pkg from "../../package.json";
import type { ChainSnapshot, ChainClient } from "../chain.js";
import { DoctorCard } from "../components/DoctorCard.js";
import { UpdateCard } from "../panels/UpdateCard.js";

/** The facts about this instance, out of the conversation's way. */
export function AboutPage({
  snapshot,
  client,
  logText,
  onLoadLog,
}: {
  snapshot: ChainSnapshot;
  client: ChainClient;
  logText: string | null;
  onLoadLog: () => void;
}): ReactElement {
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">About</h2>
        <p className="panel__slogan">One agent, everywhere</p>
      </header>
      <ul className="panel__list">
        <li className="panel__item">
          <span className="panel__path">Version</span>
          <span className="panel__src">{pkg.version}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Node</span>
          <span className="panel__src">{snapshot.node}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Chain</span>
          <span className="panel__src">{snapshot.chain}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Daemon</span>
          <span className="panel__src">{snapshot.status === "open" ? "running" : "waiting"}</span>
        </li>
      </ul>
      <DoctorCard client={client} />
      <UpdateCard daemon={client} />
      <details className="onboarding__daemon">
        <summary className="panel__label">Daemon log</summary>
        <button type="button" className="panel__secondary panel__secondary--inline" onClick={onLoadLog}>
          Load log
        </button>
        {logText !== null ? <pre className="onboarding__code onboarding__log">{logText}</pre> : null}
      </details>
    </section>
  );
}
