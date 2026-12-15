/**
 * Artifacts (C11), the small honest subset: an HTML or SVG code block in
 * an answer can be previewed where it sits, instead of copied out to a
 * file and opened elsewhere. The preview is the same trust shape as an
 * MCP App frame — sandboxed scripts only, fed by srcDoc, never a URL —
 * because model-written HTML is untrusted content in the owner's app.
 * What this is not: a canvas with versions, editing or persistence. The
 * block in the conversation is the artifact; the preview just draws it.
 *
 * The sandbox alone does not stop the frame reaching the network: an
 * artifact could load a tracker, a miner or a CDN script the owner never
 * asked for. So every preview document also carries a content security
 * policy that keeps it inline-only — no fetches, no external scripts,
 * styles, images or fonts, no forms, no nested frames. Inline script
 * and style (the interactive demo the block actually is) still run,
 * inside the opaque-origin sandbox. An SVG preview needs no script at
 * all, so its policy forbids script outright: an SVG with an onload
 * handler renders as a picture, inert.
 */

export type ArtifactKind = "html" | "svg";

/** Past this the preview refuses and the code stays; same cap as MCP Apps. */
export const MAX_ARTIFACT_CHARS = 512 * 1024;

const HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; " +
  "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; " +
  "font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; " +
  "frame-src 'none'; object-src 'none'";
const SVG_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; " +
  "img-src data:; font-src data:; connect-src 'none'; form-action 'none'; " +
  "base-uri 'none'; frame-src 'none'; object-src 'none'";

function cspMeta(kind: ArtifactKind): string {
  return `<meta http-equiv="Content-Security-Policy" content="${kind === "svg" ? SVG_CSP : HTML_CSP}">`;
}

/** Whether a fenced block is previewable, by its language tag. */
export function artifactKind(lang: string): ArtifactKind | null {
  // The fence info string may carry attributes after the language
  // (```html title="demo"); the first word is the language.
  const clean = (lang.trim().toLowerCase().split(/\s+/)[0] ?? "").replace(/^\./, "");
  if (clean === "html" || clean === "htm" || clean === "xhtml") return "html";
  if (clean === "svg" || clean === "svg+xml") return "svg";
  return null;
}

/**
 * Whether this block should offer a preview at all: non-empty, inside
 * the size cap, and — for SVG — actually containing an `<svg>` element,
 * so a mislabelled block does not offer a blank frame.
 */
export function artifactPreviewable(kind: ArtifactKind, text: string): boolean {
  if (text.trim().length === 0 || text.length > MAX_ARTIFACT_CHARS) return false;
  if (kind === "svg" && !/<svg[\s>]/i.test(text)) return false;
  return true;
}

/**
 * The document the sandboxed frame loads, policy first. A full HTML
 * document keeps its own markup with the CSP inserted at the top of its
 * head (before anything it might load); a fragment is wrapped so it
 * renders as a page. SVG is centred on a plain page. Past the cap the
 * document is a plain refusal — the caller already hides the preview
 * there, and this keeps the bound true for any caller.
 */
export function artifactDocument(kind: ArtifactKind, text: string): string {
  if (text.length > MAX_ARTIFACT_CHARS) {
    return (
      `<!doctype html><html><head><meta charset="utf-8">${cspMeta(kind)}</head>` +
      `<body><p>This preview is too large to draw.</p></body></html>`
    );
  }
  if (kind === "svg") {
    return (
      `<!doctype html><html><head><meta charset="utf-8">${cspMeta(kind)}` +
      `<meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#1e1e2e}` +
      `svg{max-width:100%;height:auto}</style></head><body>${text}</body></html>`
    );
  }
  const stripped = text.replace(/^\ufeff/, "").replace(/^\s*(?:<!--[\s\S]*?-->\s*)*/, "");
  if (/^(<!doctype|<html[\s>])/i.test(stripped)) {
    const head = /<head(?:\s[^>]*)?>/i.exec(text);
    if (head !== null) {
      const at = head.index + head[0].length;
      return `${text.slice(0, at)}${cspMeta(kind)}${text.slice(at)}`;
    }
    const html = /<html(?:\s[^>]*)?>/i.exec(text);
    if (html !== null) {
      const at = html.index + html[0].length;
      return `${text.slice(0, at)}<head>${cspMeta(kind)}</head>${text.slice(at)}`;
    }
    return `${cspMeta(kind)}${text}`;
  }
  return (
    `<!doctype html><html><head><meta charset="utf-8">${cspMeta(kind)}` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<style>body{margin:16px;font-family:system-ui,sans-serif}</style></head><body>${text}</body></html>`
  );
}
