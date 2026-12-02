import { useState } from "react";
import type { ReactElement } from "react";

/** The invite is a long string that is only interesting once, so it stays shut. */
export function InviteBlock({ code }: { code: string }): ReactElement {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="rail__invite">
      <button type="button" className="panel__secondary" onClick={() => setOpen((value) => !value)}>
        {open ? "Hide the invite" : "Invite a device"}
      </button>
      {open ? (
        <>
          <code className="onboarding__code">{code}</code>
          <button
            type="button"
            className="rail__invitecopy"
            onClick={() => {
              void navigator.clipboard?.writeText(code).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </>
      ) : null}
    </div>
  );
}
