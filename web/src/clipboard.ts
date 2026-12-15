/**
 * Copy text to the clipboard, honestly: resolves true only when the write
 * landed. The Clipboard API needs a secure context and a focused document;
 * where it is missing or refused the caller says so instead of pretending
 * the text is on the clipboard.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || navigator.clipboard === undefined) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
