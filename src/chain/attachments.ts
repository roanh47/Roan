/**
 * Files attached to a message.
 *
 * A photo has ridden on the message event as `image` since the composer
 * learned to attach one; that field stays exactly as it was, so an older
 * client still sees the first photo. Several photos ride as `images`
 * instead (never both — the base64 would be stored twice), and text-like
 * files ride as `attachments`: the name and the whole content, inline.
 * Inline is the point: the content is part of the conversation, so it
 * syncs with the chain like the words do (rule 9) and every device can
 * replay the turn. The caps keep one message from becoming a file store.
 *
 * This module is pure — classification, validation of untrusted frame
 * data, and the wording the model reads — so the composer, the control
 * socket and history replay all agree on the same rules.
 */

/** One photo, downscaled by the composer before it ever leaves the device. */
export interface AttachedImage {
  readonly mime: string;
  /** Base64, no data-url prefix. */
  readonly data: string;
}

/** One text-like file, carried whole and inline. */
export interface TextAttachment {
  readonly name: string;
  readonly content: string;
}

/** What one message may carry. The composer says these numbers out loud. */
export const MAX_IMAGES = 4;
export const MAX_TEXT_ATTACHMENTS = 8;
export const MAX_ATTACHMENTS = 10;
/** Characters per text file, and across all of them in one message. */
export const MAX_TEXT_ATTACHMENT_CHARS = 64_000;
export const MAX_TEXT_ATTACHMENTS_TOTAL_CHARS = 192_000;
/** The long-standing per-photo ceiling on the base64 payload. */
export const MAX_IMAGE_DATA_CHARS = 1_600_000;

/**
 * Extensions the composer reads as text: notes, logs, data and code.
 * Anything else is refused by name rather than guessed at — a binary read
 * as text helps nobody. A PDF is its own kind: its text is extracted
 * (chain/pdf-text.ts) and rides as a text attachment like the rest.
 */
export const TEXT_ATTACHMENT_EXTENSIONS: readonly string[] = [
  "txt", "text", "md", "markdown", "rst", "log", "out",
  "json", "jsonl", "ndjson", "csv", "tsv", "xml", "yaml", "yml",
  "toml", "ini", "cfg", "conf", "properties", "diff", "patch",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs",
  "java", "c", "h", "cpp", "hpp", "cs", "php", "swift", "kt", "kts",
  "sh", "bash", "zsh", "fish", "ps1", "sql", "html", "htm", "css",
  "scss", "less", "vue", "svelte", "lua", "pl", "r", "jl", "ex",
  "erl", "hs", "ml", "scala", "clj", "dart", "groovy", "gradle",
  "cmake", "dockerfile", "makefile", "gitignore", "editorconfig", "ipynb",
];

const TEXT_EXTENSIONS = new Set(TEXT_ATTACHMENT_EXTENSIONS);

/** Extensionless names that are still plainly text. */
const TEXT_BASENAMES = new Set(["dockerfile", "makefile", "readme", "license", "changelog"]);

export type AttachmentKind = "image" | "text" | "pdf" | "unsupported";

/** How a picked, pasted or dropped file will be treated, by name and type. */
export function classifyAttachmentFile(name: string, mime: string): AttachmentKind {
  const type = mime.toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf" || name.toLowerCase().endsWith(".pdf")) return "pdf";
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  if (TEXT_EXTENSIONS.has(extension) || TEXT_BASENAMES.has(base.toLowerCase())) return "text";
  if (type.startsWith("text/")) return "text";
  if (type === "application/json" || type === "application/xml" || type === "application/x-yaml") {
    return "text";
  }
  return "unsupported";
}

/** Why a file was refused, in words the owner can act on. */
export function unsupportedAttachmentReason(name: string, mime: string): string {
  if (mime.toLowerCase() === "application/pdf" || name.toLowerCase().endsWith(".pdf")) {
    return `"${name}" holds no readable text — it may be scanned pages or encrypted. Paste its text, or attach a .txt or .md export.`;
  }
  return `"${name}" is not a photo or a text-like file (txt, md, code, log, json, csv…), so it was not attached.`;
}

/**
 * Whether read-as-text content is really binary in disguise: a NUL byte, or
 * enough control characters that no editor wrote this.
 */
export function looksBinary(content: string): boolean {
  if (content.includes("\u0000")) return true;
  const sample = content.slice(0, 4096);
  if (sample.length === 0) return false;
  let control = 0;
  for (const char of sample) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 && char !== "\n" && char !== "\r" && char !== "\t" && char !== "\f") control += 1;
  }
  return control / sample.length > 0.05;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A display name that cannot smuggle a path or a control character. */
export function attachmentDisplayName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = [...base].filter((char) => (char.codePointAt(0) ?? 0) >= 32).join("").trim();
  return (clean.length > 0 ? clean : "attachment.txt").slice(0, 120);
}

/**
 * Text attachments from an untrusted frame or a stored event: only the
 * well-formed ones, names cleaned, every cap enforced by dropping the
 * excess rather than failing the message the owner already sent.
 */
export function normalizeTextAttachments(value: unknown): TextAttachment[] {
  if (!Array.isArray(value)) return [];
  const out: TextAttachment[] = [];
  let total = 0;
  // A frame full of junk entries is scanned only so far: the caps keep
  // at most MAX_TEXT_ATTACHMENTS, and ten thousand refusals is a flood,
  // not a message.
  for (const entry of value.slice(0, 10_000)) {
    if (out.length >= MAX_TEXT_ATTACHMENTS) break;
    if (!isRecord(entry)) continue;
    const name = entry["name"];
    const content = entry["content"];
    if (typeof name !== "string" || typeof content !== "string") continue;
    const room = Math.min(MAX_TEXT_ATTACHMENT_CHARS, MAX_TEXT_ATTACHMENTS_TOTAL_CHARS - total);
    if (room <= 0) break;
    const kept = content.slice(0, room);
    out.push({ name: attachmentDisplayName(name), content: kept });
    total += kept.length;
  }
  return out;
}

const IMAGE_MIME = /^image\/[a-z0-9][a-z0-9.+-]{0,63}$/i;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function normalizeImage(value: unknown): AttachedImage | null {
  if (!isRecord(value)) return null;
  const mime = value["mime"];
  const data = value["data"];
  if (typeof mime !== "string" || typeof data !== "string") return null;
  // The mime is interpolated into a data URL for the provider; anything
  // that is not a plain image type (parameters, whitespace, a second
  // scheme) is refused rather than smuggled through.
  if (!IMAGE_MIME.test(mime)) return null;
  if (data.length === 0 || data.length >= MAX_IMAGE_DATA_CHARS) return null;
  if (!BASE64.test(data)) return null;
  return { mime: mime.toLowerCase(), data };
}

/**
 * The photos on a frame or event. `images` is the multi-photo field;
 * the older single `image` is read when it is the only one present, so
 * frames and events written before multi-photo still land whole.
 */
export function normalizeImages(image: unknown, images: unknown): AttachedImage[] {
  if (Array.isArray(images)) {
    const out: AttachedImage[] = [];
    for (const entry of images.slice(0, 10_000)) {
      if (out.length >= MAX_IMAGES) break;
      const kept = normalizeImage(entry);
      if (kept !== null) out.push(kept);
    }
    if (out.length > 0) return out;
  }
  const single = normalizeImage(image);
  return single === null ? [] : [single];
}

/** The fields a message event stores for its photos: one stays legacy. */
export function imageEventFields(images: readonly AttachedImage[]): {
  image?: AttachedImage;
  images?: AttachedImage[];
} {
  const first = images[0];
  if (first === undefined) return {};
  if (images.length === 1) return { image: first };
  return { images: [...images] };
}

/** The text attachments stored on a message event, if any. */
export function textAttachmentsOf(data: unknown): TextAttachment[] {
  return isRecord(data) ? normalizeTextAttachments(data["attachments"]) : [];
}

/** The photos stored on a message event, legacy field included. */
export function imagesOf(data: unknown): AttachedImage[] {
  return isRecord(data) ? normalizeImages(data["image"], data["images"]) : [];
}

/**
 * One attachment as the model reads it: named, fenced with a fence longer
 * than any backtick run inside, so the file cannot break out of its block.
 */
export function formatTextAttachment(attachment: TextAttachment): string {
  let longest = 0;
  for (const run of attachment.content.matchAll(/`+/g)) {
    longest = Math.max(longest, run[0].length);
  }
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `[Attached file: ${attachment.name}]\n${fence}\n${attachment.content}\n${fence}`;
}

/** The owner's words with their attachments after them, for the model. */
export function withTextAttachments(text: string, attachments: readonly TextAttachment[]): string {
  if (attachments.length === 0) return text;
  const blocks = attachments.map(formatTextAttachment).join("\n\n");
  return text.length > 0 ? `${text}\n\n${blocks}` : blocks;
}

/**
 * A stored message as history replay must present it: the words plus the
 * attachments that rode with them, so a later turn still sees the file.
 */
export function messageTextWithAttachments(text: string, data: unknown): string {
  return withTextAttachments(text, textAttachmentsOf(data));
}
