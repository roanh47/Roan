import { useState } from "react";
import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/** The doctor, on the About screen: what this device and the chain look like. */
export function DoctorCard({ client }: { client: ChainClient }): ReactElement {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="panel__item">
      <span className="panel__path">Diagnostics</span>
      <button
        type="button"
        className="panel__secondary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          client
            .request<{ ok?: boolean; text?: string; error?: string }>("doctor")
            .then((reply) => setText(reply.ok === true ? (reply.text ?? "no diagnostics") : (reply.error ?? "doctor failed")))
            .catch((cause: unknown) => setText(cause instanceof Error ? cause.message : "doctor failed"))
            .finally(() => setBusy(false));
        }}
      >
        Run diagnostics
      </button>
      {text !== null ? <pre className="onboarding__code onboarding__log">{text}</pre> : null}
    </div>
  );
}
