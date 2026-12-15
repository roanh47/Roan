/**
 * Artifacts (C11), the small honest subset: an HTML or SVG code block in
 * an answer can be previewed where it sits, instead of copied out to a
 * file and opened elsewhere. The preview is the same trust shape as an
 * MCP App frame — sandboxed scripts only, fed by srcDoc, never a URL —
 * because model-written HTML is untrusted content in the owner's app.
 * What this is not: a canvas with versions, editing or persistence. The
 * block in the conversation is the artifact; the preview just draws it.
 */

export type ArtifactKind = "html" | "svg";

/** Past this the preview refuses and the code stays; same cap as MCP Apps. */
export const MAX_ARTIFACT_CHARS = 512 * 1024;

/** Whether a fenced block is previewable, by its language tag. */
export function artifactKind(lang: string): ArtifactKind | null {
  const clean = lang.trim().toLowerCase();
  if (clean === "html" || clean === "htm") return "html";
  if (clean === "svg") return "svg";
  return null;
}

/**
 * The document the sandboxed frame loads. A full HTML document passes
 * through; a fragment is wrapped so it renders as a page. SVG is
 * centred on a plain page. Nothing is fetched: the document is the
 * block, whole.
 */
export function artifactDocument(kind: ArtifactKind, text: string): string {
  if (kind === "svg") {
    return (
      `<!doctype html><html><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#fff}` +
      `svg{max-width:100%;height:auto}</style></head><body>${text}</body></html>`
    );
  }
  if (/^\s*(<!doctype|<html[\s>])/i.test(text)) return text;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<style>body{margin:16px;font-family:system-ui,sans-serif}</style></head><body>${text}</body></html>`
  );
}
