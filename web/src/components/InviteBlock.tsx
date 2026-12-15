import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { QrCode } from "./QrCode.js";

/**
 * One outstanding invite: the code, its QR square, when it dies, and the
 * button that kills it early. An invite works once and expires, so the
 * countdown is part of the code, not fine print.
 */
export function InviteBlock({
  code,
  expiresAt,
  onRevoke,
}: {
  code: string;
  expiresAt: number | null;
  onRevoke?: () => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open || expiresAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, expiresAt]);

  const secondsLeft =
    expiresAt === null ? null : Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const expiryText =
    secondsLeft === null
      ? null
      : secondsLeft <= 0
        ? "This invite has expired; make a fresh one."
        : `Works once, for ${String(Math.floor(secondsLeft / 60))}:${String(secondsLeft % 60).padStart(2, "0")} more.`;

  return (
    <div className="rail__invite">
      <button type="button" className="panel__secondary" onClick={() => setOpen((value) => !value)}>
        {open ? "Hide the invite" : "Invite a device"}
      </button>
      {open ? (
        <>
          <p className="panel__hint">
            On the other device, open Roan and choose Join, then scan this square or paste the
            code. Keep both devices awake and reachable — same Wi-Fi, or Tailscale when apart.
            School networks often block device-to-device traffic; home Wi-Fi or Tailscale usually
            works, and no server is needed. The other device adopts this chain, including its
            model and key.
          </p>
          {expiryText !== null ? (
            <p className="panel__hint" role="status">{expiryText}</p>
          ) : null}
          <QrCode text={code} label="QR code for the invite" />
          <code className="onboarding__code">{code}</code>
          <button
            type="button"
            className="rail__invitecopy"
            onClick={() => {
              void navigator.clipboard?.writeText(code).then(
                () => {
                  setCopied(true);
                  setCopyFailed(false);
                },
                () => {
                  setCopied(false);
                  setCopyFailed(true);
                },
              );
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
          {onRevoke !== undefined ? (
            <button type="button" className="rail__invitecopy" onClick={onRevoke}>
              Revoke this invite
            </button>
          ) : null}
          {copyFailed ? (
            <p className="panel__hint" role="status">
              Copy failed — select the code text above and copy it by hand.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
