import { useMemo, type ReactElement } from "react";
import { encodeQr } from "../qr.js";

/**
 * The invite (or pairing link) as a scannable square. Rendered as one SVG
 * path from the hand-rolled encoder in qr.ts, with the four-module quiet
 * zone scanners expect. Dark modules on white regardless of theme: a QR
 * code is read by a camera, not by the person looking at the app.
 */
export function QrCode({ text, label }: { text: string; label: string }): ReactElement | null {
  const path = useMemo(() => {
    try {
      const qr = encodeQr(text);
      const quiet = 4;
      let d = "";
      for (let y = 0; y < qr.size; y++) {
        for (let x = 0; x < qr.size; x++) {
          if (qr.modules[y]?.[x] === true) {
            d += `M${String(x + quiet)} ${String(y + quiet)}h1v1h-1z`;
          }
        }
      }
      return { d, extent: qr.size + quiet * 2 };
    } catch {
      return null;
    }
  }, [text]);
  if (path === null) {
    return (
      <p className="panel__hint" role="status">
        This code is too long to show as a QR code; copy the text instead.
      </p>
    );
  }
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${String(path.extent)} ${String(path.extent)}`}
      role="img"
      aria-label={label}
    >
      <rect width={path.extent} height={path.extent} fill="#ffffff" />
      <path d={path.d} fill="#000000" />
    </svg>
  );
}
