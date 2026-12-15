import { useCallback, useEffect, useState } from "react";
import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import {
  parseTailnetStatus,
  tailnetChecklist,
  tailnetHeadline,
  type ChecklistStatus,
  type TailnetStatus,
} from "../tailnet.js";
import { guideOsForPlatform, NO_RELAY_NOTE, OS_GUIDES, SCHOOL_FALLBACKS, type GuideOs } from "../tailnet-guide.js";

const STEP_MARK: Record<ChecklistStatus, string> = {
  done: "✓",
  todo: "○",
  unknown: "?",
  blocked: "!",
};

/**
 * The Tailscale setup screen: what the daemon sees on this device,
 * the three-step checklist, per-system install steps, and the honest
 * school-network fallbacks. It checks on open and on demand — never
 * on a timer, because asking Tailscale is the daemon running its CLI,
 * and a screen nobody is looking at should not do that.
 */
export function TailnetCard({ client }: { client: ChainClient }): ReactElement {
  const [report, setReport] = useState<TailnetStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [os, setOs] = useState<GuideOs | null>(null);

  const check = useCallback((): void => {
    setChecking(true);
    client
      .request<unknown>("tailnet_status")
      .then((answer) => {
        const reply =
          typeof answer === "object" && answer !== null
            ? (answer as Record<string, unknown>)
            : {};
        const report = reply["ok"] === true ? parseTailnetStatus(reply["tailnet"]) : null;
        if (report !== null) {
          setReport(report);
          setError(null);
          setOs((current) => current ?? guideOsForPlatform(report.platform));
        } else {
          setError(
            typeof reply["error"] === "string"
              ? reply["error"].slice(0, 500)
              : "the daemon did not answer the tailnet check",
          );
        }
      })
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "the daemon did not answer the tailnet check"),
      )
      .finally(() => setChecking(false));
  }, [client]);

  useEffect(() => {
    check();
  }, [check]);

  const guide = OS_GUIDES.find((entry) => entry.os === (os ?? "linux")) ?? OS_GUIDES[0];
  const headline = report === null ? null : tailnetHeadline(report);
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Tailscale &amp; school networks</h2>
      </header>
      <p className="panel__sub">
        A laptop and a phone are enough — no home server. Tailscale lets the two find each other
        wherever they are; without it, Roan syncs whenever they share a network that lets them talk.
      </p>
      <button type="button" className="panel__secondary" disabled={checking} onClick={check}>
        {checking ? "Checking…" : report === null ? "Check this device" : "Check again"}
      </button>
      {error !== null ? (
        <p className="panel__hint" role="status">
          The check failed: {error}. The steps below still apply.
        </p>
      ) : null}
      {report === null && error === null ? (
        <p className="panel__hint" role="status">
          Asking this device about its tailnet…
        </p>
      ) : null}
      {report !== null && headline !== null ? (
        <>
          <p className={`tailnet__headline tailnet__headline--${headline.tone}`} role="status">
            {headline.title}
          </p>
          <p className="panel__sub">{headline.detail}</p>
          <ol className="setupguide__steps">
            {tailnetChecklist(report).map((step) => (
              <li
                key={step.id}
                className={step.status === "done" ? "setupguide__step setupguide__step--done" : "setupguide__step"}
              >
                <span className="setupguide__mark" aria-hidden="true">
                  {STEP_MARK[step.status]}
                </span>
                <span className="setupguide__body">
                  <span className="setupguide__steptitle">
                    {step.title}
                    <span className="sr-only"> ({step.status})</span>
                  </span>
                  <span className="setupguide__detail">{step.detail}</span>
                </span>
              </li>
            ))}
          </ol>
          {report.authUrl !== null ? (
            <p className="panel__sub">
              <a href={report.authUrl} target="_blank" rel="noreferrer">
                Open the Tailscale sign-in page
              </a>{" "}
              for this device, then check again.
            </p>
          ) : null}
          <ul className="panel__list">
            <li className="panel__item">
              <span className="panel__path">This device</span>
              <span className="panel__src">
                {report.self === null
                  ? "no tailnet address yet"
                  : `${report.self.dnsName ?? report.self.name ?? "this device"}${report.self.ipv4 === null ? "" : ` · ${report.self.ipv4}`}`}
              </span>
            </li>
            <li className="panel__item">
              <span className="panel__path">MagicDNS</span>
              <span className="panel__src">
                {report.magicDns.enabled === null
                  ? "not reported"
                  : report.magicDns.enabled
                    ? `on${report.magicDns.suffix === null ? "" : ` (${report.magicDns.suffix})`}`
                    : "off — addresses still work, names may not"}
              </span>
            </li>
            <li className="panel__item">
              <span className="panel__path">Other devices</span>
              <span className="panel__src">
                {report.peersKnown
                  ? `${String(report.peersOnline)} online of ${String(report.peersTotal)} on the tailnet`
                  : "cannot be listed from this device"}
              </span>
            </li>
          </ul>
          {report.peersKnown && report.peers.length > 0 ? (
            <ul className="panel__list">
              {report.peers.map((peer) => (
                <li key={`${peer.dnsName ?? peer.name ?? peer.ipv4 ?? "peer"}`} className="panel__item">
                  <span className="panel__path">{peer.name ?? peer.dnsName ?? "a device"}</span>
                  <span className="panel__src">
                    {peer.online ? "online" : "offline"}
                    {peer.ipv4 === null ? "" : ` · ${peer.ipv4}`}
                    {peer.online ? (peer.direct ? " · direct" : peer.relay === null ? "" : ` · via relay ${peer.relay}`) : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {report.health.map((line) => (
            <p key={line} className="panel__hint" role="status">
              Tailscale says: {line}
            </p>
          ))}
        </>
      ) : null}

      <h3 className="panel__label">Set it up</h3>
      <div className="tailnet__osrow" role="group" aria-label="Choose a system">
        {OS_GUIDES.map((entry) => (
          <button
            key={entry.os}
            type="button"
            className={entry.os === guide?.os ? "panel__secondary tailnet__os tailnet__os--current" : "panel__secondary tailnet__os"}
            aria-pressed={entry.os === guide?.os}
            onClick={() => setOs(entry.os)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {guide !== undefined ? (
        <>
          <ol className="tailnet__steps">
            {guide.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="panel__sub">
            <a href={guide.downloadUrl} target="_blank" rel="noreferrer">
              {guide.downloadLabel}
            </a>
          </p>
        </>
      ) : null}

      <h3 className="panel__label">When the network blocks it</h3>
      <p className="panel__sub">{NO_RELAY_NOTE}</p>
      {SCHOOL_FALLBACKS.map((option) => (
        <div key={option.title}>
          <h4 className="panel__subtitle">{option.title}</h4>
          <p className="panel__sub">{option.detail}</p>
        </div>
      ))}
    </section>
  );
}
