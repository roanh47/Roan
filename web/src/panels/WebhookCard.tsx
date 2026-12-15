import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/**
 * Inbound webhooks: another system POSTs a signed event to this device's
 * `/webhook` route and Roan runs a turn on it. Off until a secret is set
 * here; the secret syncs with the chain (every device accepts the same
 * senders) and is never shown again — this card only knows on or off.
 */
export function WebhookCard({ client }: { client: ChainClient }): ReactElement {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [secret, setSecret] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    client
      .request<{ ok?: boolean; configured?: boolean }>("webhook_inbound_status")
      .then((answer) => {
        if (live) setConfigured(answer.configured === true);
      })
      .catch(() => {
        if (live) setNote("The daemon did not answer; webhook status is unknown.");
      });
    return () => {
      live = false;
    };
  }, [client]);

  async function apply(kind: "webhook_inbound_secret_set" | "webhook_inbound_secret_remove"): Promise<void> {
    setBusy(true);
    setNote(null);
    try {
      const answer = await client.request<{ ok?: boolean; configured?: boolean; error?: string }>(
        kind,
        kind === "webhook_inbound_secret_set" ? { secret } : {},
      );
      if (answer.ok === true) {
        setConfigured(answer.configured === true);
        setSecret("");
        setNote(
          answer.configured === true
            ? "Inbound webhooks are on. The secret is saved and synced; it is not shown again."
            : "Inbound webhooks are off.",
        );
      } else {
        setNote(answer.error ?? "that did not work");
      }
    } catch (error: unknown) {
      setNote(error instanceof Error ? error.message : "that did not work");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Inbound webhooks</h2>
      </header>
      <p className="panel__sub">
        Another system can POST a signed JSON event to <code>/webhook</code> on this device&apos;s
        Roan port, and Roan runs a turn on it in its own conversation. Requests are signed with
        HMAC-SHA256 (<code>x-roan-signature: t=&lt;seconds&gt;,v1=&lt;digest of
        &quot;timestamp.body&quot;&gt;</code>); unsigned, stale and replayed requests are refused.
        The sender must be able to reach this device — on a loopback-only daemon that means a
        tunnel or a wider bind. Status:{" "}
        <strong>{configured === null ? "unknown" : configured ? "on" : "off"}</strong>.
      </p>
      <label className="panel__label" htmlFor="webhook-secret">
        {configured === true ? "Replace the secret" : "Set a secret to turn it on"}
      </label>
      <input
        id="webhook-secret"
        className="panel__input"
        type="password"
        autoComplete="new-password"
        value={secret}
        onChange={(event) => setSecret(event.target.value)}
        placeholder="at least 8 characters"
      />
      <div className="panel__leave-row">
        <button
          type="button"
          className="panel__secondary"
          disabled={busy || secret.trim().length < 8}
          onClick={() => void apply("webhook_inbound_secret_set")}
        >
          {configured === true ? "Replace secret" : "Turn on"}
        </button>
        {configured === true ? (
          <button
            type="button"
            className="panel__leave-open"
            disabled={busy}
            onClick={() => void apply("webhook_inbound_secret_remove")}
          >
            Turn off
          </button>
        ) : null}
      </div>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
    </section>
  );
}
