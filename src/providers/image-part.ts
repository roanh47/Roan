/**
 * Reading an attached image out of the loop's OpenAI-shaped content parts.
 *
 * The loop carries a photo as an `image_url` part whose URL is a data URL
 * (`data:image/png;base64,…`). OpenAI-compatible servers take that as-is;
 * Anthropic and Google want the media type and the base64 payload as separate
 * fields, and both accept a plain `https:` URL in their own spelling. This is
 * the one place that knows how to split the two forms, so neither adapter
 * grows its own parser.
 */

/** An image part, split into the pieces a native adapter can send. */
export type ImagePart =
  | { readonly kind: "base64"; readonly mediaType: string; readonly data: string }
  | { readonly kind: "url"; readonly url: string };

const DATA_URL = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/;

/**
 * Splits an `image_url` URL into base64 or remote form.
 *
 * Returns `null` for anything neither adapter can carry (a non-base64 data
 * URL, an empty payload, a scheme that is not http/https): the caller drops
 * the part rather than sending a placeholder the model would read as text.
 */
export function parseImageUrl(url: string): ImagePart | null {
  const trimmed = url.trim();
  if (trimmed === "") return null;

  const data = DATA_URL.exec(trimmed);
  if (data !== null) {
    const mediaType = data[1];
    const payload = data[3];
    if (data[2] === undefined || mediaType === undefined || payload === undefined) return null;
    if (!mediaType.startsWith("image/") || payload.trim() === "") return null;
    return { kind: "base64", mediaType, data: payload.trim() };
  }

  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return { kind: "url", url: trimmed };
  }
  return null;
}
