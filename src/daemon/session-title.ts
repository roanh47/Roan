/**
 * Model-generated conversation titles (ledger M08).
 *
 * The free title is a slice of the first message (`autoTitleFor`); it lands
 * immediately so the rail is never blank. When the owner has set a
 * background (auxiliary) model, that cheap model then names the
 * conversation properly after the first turn — and only then: no
 * background slot means no extra model call and no surprise cost on the
 * main model. The generated title replaces the slice only while the slice
 * is still the title, so a rename the owner made during the turn wins.
 */

export const TITLE_MAX_CHARS = 60;

/** The prompt for the background model: the first exchange, clipped. */
export function titlePrompt(userText: string, assistantText: string): string {
  const clip = (text: string): string => text.trim().slice(0, 600);
  return [
    "Name this conversation in at most six words.",
    "Reply with the title only: no quotes, no markdown, no trailing period.",
    "",
    `User: ${clip(userText)}`,
    `Assistant: ${clip(assistantText)}`,
  ].join("\n");
}

/**
 * A model reply back into a title, or null when it is not one. The reply
 * is untrusted input: first line only, quotes/markdown stripped, length
 * capped, and a paragraph pretending to be a title is refused.
 */
export function cleanGeneratedTitle(reply: string): string | null {
  const firstLine = reply.split(/\r?\n/)[0] ?? "";
  const cleaned = firstLine
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^(?:title\s*:\s*)/i, "")
    .replace(/^["'“”‘’`*_]+|["'“”‘’`*_.]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0 || cleaned.length > TITLE_MAX_CHARS) return null;
  if (cleaned.split(" ").length > 10) return null;
  return cleaned;
}

/**
 * Whether a generated title may land: only over the untouched slice
 * title, never over a name the owner (or a peer) chose meanwhile.
 */
export function mayReplaceTitle(currentTitle: string, sliceTitle: string): boolean {
  return currentTitle === sliceTitle;
}
