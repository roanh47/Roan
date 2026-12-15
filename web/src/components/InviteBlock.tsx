import { useState } from "react";
import type { ReactElement } from "react";

/** The invite is a long string that is only interesting once, so it stays shut. */
export function InviteBlock({ code }: { code: string }): ReactElement {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  return (
    <div className="rail__invite">
      <button type="button" className="panel__secondary" onClick={() => setOpen((value) => !value)}>
        {open ? "Hide the invite" : "Invite a device"}
      </button>
      {open ? (
        <>
          <p className="panel__hint">
            On the other device, open Roan and choose Join, then paste this code. Keep both
            devices awake and reachable — same Wi-Fi, or Tailscale when apart. School networks
            often block device-to-device traffic; home Wi-Fi or Tailscale usually works, and no
            server is needed. The other device adopts this chain, including its model and key.
          </p>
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
