import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { QrCode } from "../components/QrCode.js";

interface PairingOffer {
  code: string;
  expiresAt: number;
  urls: string[];
}

/**
 * Pair another browser with this device.
 *
 * The code is one-time and short-lived: the other browser opens the
 * link (or types the code) and receives this device's control token
 * exactly once. The link is shown as a QR square (the hand-rolled
 * encoder in qr.ts) and as text to copy.
 */
export function PairingCard({ client }: { client: ChainClient }): ReactElement {
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (offer === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [offer]);

  const expired = offer !== null && now >= offer.expiresAt;
  useEffect(() => {
    if (expired) setNote("That code expired. Make a new one when the other browser is ready.");
  }, [expired]);

  async function create(): Promise<void> {
    setBusy(true);
    setNote(null);
    try {
      const answer = await client.request<{
        ok?: boolean;
        code?: string;
        expiresAt?: number;
        urls?: string[];
        error?: string;
      }>("control_pairing_create");
      if (answer.ok === true && typeof answer.code === "string" && typeof answer.expiresAt === "number") {
        setOffer({ code: answer.code, expiresAt: answer.expiresAt, urls: answer.urls ?? [] });
      } else {
        setNote(answer.error ?? "could not make a pairing code");
      }
    } catch (error: unknown) {
      setNote(error instanceof Error ? error.message : "could not make a pairing code");
    } finally {
      setBusy(false);
    }
  }

  async function cancel(): Promise<void> {
    setOffer(null);
    setNote(null);
    await client.request("control_pairing_cancel").catch(() => undefined);
  }

  // When this page itself came from the daemon, its origin is the
  // address the other browser should use; in the app shell the daemon
  // names its tailnet addresses instead.
  const origin =
    window.location.protocol.startsWith("http") && window.location.hostname !== "tauri.localhost"
      ? window.location.origin
      : null;
  const link =
    offer === null
      ? null
      : origin !== null
        ? `${origin}/?pair=${offer.code}`
        : (offer.urls[0] ?? null);
  const secondsLeft =
    offer === null ? 0 : Math.max(0, Math.ceil((offer.expiresAt - now) / 1000));

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Pair another browser</h2>
      </header>
      <p className="panel__sub">
        Open Roan in a browser on your tailnet and pair it with a one-time code. The code works
        once, for five minutes, and hands that browser this device&apos;s control credential —
        no token to copy around.
      </p>
      {offer === null || expired ? (
        <button
          type="button"
          className="panel__secondary"
          disabled={busy}
          onClick={() => void create()}
        >
          Make a pairing code
        </button>
      ) : (
        <>
          <p className="panel__sub" role="status">
            Code <strong>{offer.code}</strong> — {secondsLeft}s left, one use.
          </p>
          {link !== null ? (
            <>
              <p className="panel__sub">
                Scan this with the other browser, or open the link there:
              </p>
              <QrCode text={link} label="QR code for the pairing link" />
              <p className="panel__path">{link}</p>
              <button
                type="button"
                className="panel__secondary"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(link)
                    .then(() => setNote("Pairing link copied."))
                    .catch(() => setNote("Copy failed; select the link text instead."));
                }}
              >
                Copy pairing link
              </button>
            </>
          ) : (
            <p className="panel__sub">
              This device has no tailnet address to link to, so there is no link to open. Put
              both devices on the same Wi-Fi or sign both in to Tailscale, then make a fresh
              code — or type this code into the pairing box on the other browser if it already
              reached this device. School networks often block device-to-device traffic.
            </p>
          )}
          <button type="button" className="panel__secondary" onClick={() => void cancel()}>
            Cancel this code
          </button>
        </>
      )}
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
    </section>
  );
}
