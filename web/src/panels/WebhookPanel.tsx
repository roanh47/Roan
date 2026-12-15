import { useCallback, useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/**
 * The outbound webhook: where `send_webhook` delivers signed events.
 * Address and secret are synced config (rule 9); the secret is only ever
 * set or removed here, never shown — the screen knows whether one is set.
 */
interface WebhookAnswer {
  ok?: boolean;
  error?: string;
  webhook?: { url: string; secretSet: boolean; problem: string | null };
}

export function WebhookPanel({ client }: { client: ChainClient }): ReactElement {
  const [url, setUrl] = useState("");
  const [secretSet, setSecretSet] = useState<boolean | null>(null);
  const [secret, setSecret] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const take = useCallback((answer: WebhookAnswer, done: string | null): boolean => {
    if (answer.ok === true && answer.webhook !== undefined) {
      setUrl(answer.webhook.url);
      setSecretSet(answer.webhook.secretSet);
      setStatus(answer.webhook.problem ?? done);
      return true;
    }
    setStatus(answer.error ?? "that did not work");
    return false;
  }, []);

  useEffect(() => {
    void client
      .request<WebhookAnswer>("webhook_config_status")
      .then((answer) => take(answer, null))
      .catch(() => setStatus("could not read the webhook settings"));
  }, [client, take]);

  function act(kind: string, data: Record<string, unknown>, done: string): void {
    setBusy(true);
    void client
      .request<WebhookAnswer>(kind, data)
      .then((answer) => {
        if (take(answer, done) && kind === "webhook_secret_set") setSecret("");
      })
      .catch(() => setStatus("that did not work"))
      .finally(() => setBusy(false));
  }

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Webhook</h2>
      </header>
      <p className="panel__sub">
        Roan can send signed events to one https address of yours. The address and secret sync to
        every device.
        {secretSet === null ? " Loading…" : secretSet ? " A secret is set." : " No secret is set yet."}
      </p>
      {status !== null ? (
        <p className="panel__status" role="status">
          {status}
        </p>
      ) : null}
      <div className="panel__form">
        <label>
          Webhook address
          <input
            className="panel__input"
            aria-label="Webhook address"
            placeholder="https://example.com/roan-hook"
            value={url}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="panel__primary"
          disabled={busy}
          onClick={() => act("webhook_config_save", { url: url.trim() }, "webhook address saved")}
        >
          Save webhook address
        </button>
        <label>
          Webhook secret{secretSet ? " (one is set)" : ""}
          <input
            className="panel__input"
            type="password"
            aria-label="Webhook secret"
            placeholder={secretSet ? "Paste a new secret to replace it" : "A secret only you and the receiver know"}
            value={secret}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setSecret(event.target.value)}
          />
        </label>
        <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="panel__primary"
            disabled={busy || secret.trim().length === 0}
            onClick={() => act("webhook_secret_set", { secret: secret.trim() }, "webhook secret saved")}
          >
            Save webhook secret
          </button>
          {secretSet ? (
            <button
              type="button"
              className="panel__secondary"
              disabled={busy}
              onClick={() => act("webhook_secret_remove", {}, "webhook secret removed")}
            >
              Remove secret
            </button>
          ) : null}
        </span>
      </div>
    </section>
  );
}

export default WebhookPanel;
