import { useState } from "react";
import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { copyText } from "../clipboard.js";
import { doctorChecks, doctorDiagnosticsText, type DoctorReply, type DoctorStatus } from "../doctor.js";

const STATUS_MARK: Record<DoctorStatus, string> = {
  pass: "✓",
  fail: "✗",
  warn: "!",
  info: "·",
};

/**
 * The doctor: what this device and the chain look like, as pass/fail
 * checks first and the raw text second. The copy button puts the daemon's
 * own diagnostics on the clipboard for a bug report — the daemon builds
 * that text field by field, so no key or token can ride along.
 */
export function DoctorCard({ client }: { client: ChainClient }): ReactElement {
  const [reply, setReply] = useState<DoctorReply | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="panel__item doctor">
      <span className="panel__path">Diagnostics</span>
      <div className="doctor__actions">
        <button
          type="button"
          className="panel__secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setCopied(null);
            client
              .request<DoctorReply>("doctor")
              .then((answer) => setReply(answer))
              .catch((cause: unknown) =>
                setReply({
                  ok: false,
                  error: cause instanceof Error ? cause.message : "doctor failed",
                }),
              )
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Running…" : "Run diagnostics"}
        </button>
        {reply !== null ? (
          <button
            type="button"
            className="panel__secondary"
            onClick={() => {
              void copyText(doctorDiagnosticsText(reply)).then(setCopied);
            }}
          >
            Copy diagnostics
          </button>
        ) : null}
      </div>
      {copied !== null ? (
        <p className="panel__sub" role="status">
          {copied
            ? "Diagnostics copied — paste them into a bug report."
            : "Copying did not work here; the raw diagnostics below can be selected by hand."}
        </p>
      ) : null}
      {reply !== null ? (
        <>
          <ul className="doctor__checks">
            {doctorChecks(reply).map((check) => (
              <li key={check.label} className={`doctor__check doctor__check--${check.status}`}>
                <span className="doctor__mark" aria-hidden="true">
                  {STATUS_MARK[check.status]}
                </span>
                <span className="doctor__label">{check.label}</span>
                <span className="doctor__detail">
                  <span className="sr-only">{check.status}: </span>
                  {check.detail}
                </span>
              </li>
            ))}
          </ul>
          <details className="doctor__raw">
            <summary>Raw diagnostics</summary>
            <pre className="onboarding__code onboarding__log">
              {doctorDiagnosticsText(reply)}
            </pre>
          </details>
        </>
      ) : null}
    </div>
  );
}
