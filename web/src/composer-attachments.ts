/**
 * Reading attached files in the browser: photos downscaled, text-like
 * files read whole, everything else refused with a reason. The caps and
 * classification live in `src/chain/attachments.ts`, shared with the
 * daemon, so both sides enforce the same limits.
 */
import {
  MAX_ATTACHMENTS,
  MAX_IMAGES,
  MAX_TEXT_ATTACHMENTS,
  MAX_TEXT_ATTACHMENT_CHARS,
  MAX_TEXT_ATTACHMENTS_TOTAL_CHARS,
  classifyAttachmentFile,
  looksBinary,
  unsupportedAttachmentReason,
  type AttachedImage,
  type TextAttachment,
} from "../../src/chain/attachments.js";
import { extractPdfText } from "../../src/chain/pdf-text.js";
import { renderNotebook } from "../../src/chain/notebook.js";

/** A PDF may be this large on disk; its extracted text still obeys the caps. */
const MAX_PDF_BYTES = 16 * 1024 * 1024;

/** Downscale before it ever leaves the phone: a photo is readable at 1024px. */
async function downscalePhoto(file: File): Promise<AttachedImage> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  return { mime: "image/jpeg", data: dataUrl.slice(dataUrl.indexOf(",") + 1) };
}

export interface AttachmentIntake {
  images: AttachedImage[];
  texts: TextAttachment[];
  /** One line per refused file, in the order they were offered. */
  refused: string[];
}

/**
 * One intake for the picker, paste and drag-and-drop: photos downscale,
 * text-like files are read whole (capped), everything else is refused
 * with a reason the owner can read. Files that do attach still attach
 * when a sibling is refused. Pure but for reading the files themselves:
 * the composer owns the state, this owns the rules.
 */
export async function intakeFiles(
  picked: readonly File[],
  current: { images: readonly AttachedImage[]; texts: readonly TextAttachment[] },
): Promise<AttachmentIntake> {
  const nextImages = [...current.images];
  const nextTexts = [...current.texts];
  const refused: string[] = [];
  let textChars = nextTexts.reduce((sum, entry) => sum + entry.content.length, 0);
  for (const file of picked) {
    const kind = classifyAttachmentFile(file.name, file.type);
    if (kind === "unsupported") {
      refused.push(unsupportedAttachmentReason(file.name, file.type));
      continue;
    }
    if (nextImages.length + nextTexts.length >= MAX_ATTACHMENTS) {
      refused.push(`"${file.name}" was not attached: a message carries at most ${String(MAX_ATTACHMENTS)} files.`);
      continue;
    }
    if (kind === "image") {
      if (nextImages.length >= MAX_IMAGES) {
        refused.push(`"${file.name}" was not attached: a message carries at most ${String(MAX_IMAGES)} photos.`);
        continue;
      }
      try {
        nextImages.push(await downscalePhoto(file));
      } catch {
        refused.push(
          `"${file.name}" could not be read as an image — it may be corrupt or in a format this device cannot decode.`,
        );
      }
      continue;
    }
    if (nextTexts.length >= MAX_TEXT_ATTACHMENTS) {
      refused.push(
        `"${file.name}" was not attached: a message carries at most ${String(MAX_TEXT_ATTACHMENTS)} text files.`,
      );
      continue;
    }
    if (kind === "pdf") {
      if (file.size > MAX_PDF_BYTES) {
        refused.push(`"${file.name}" is too large to attach (over 16 MB).`);
        continue;
      }
      let extracted = "";
      try {
        extracted = await extractPdfText(new Uint8Array(await file.arrayBuffer()));
      } catch {
        extracted = "";
      }
      if (extracted.length === 0) {
        refused.push(unsupportedAttachmentReason(file.name, file.type));
        continue;
      }
      const room = Math.min(MAX_TEXT_ATTACHMENT_CHARS, MAX_TEXT_ATTACHMENTS_TOTAL_CHARS - textChars);
      if (room <= 0) {
        refused.push(`"${file.name}" was not attached: the attached text together passes the limit.`);
        continue;
      }
      const content =
        extracted.length > room
          ? `${extracted.slice(0, room)}\n\n[PDF text truncated at ${String(room)} characters]`
          : extracted;
      nextTexts.push({ name: file.name, content });
      textChars += content.length;
      continue;
    }
    // A rough byte ceiling first, so a huge file is refused unread. A
    // notebook gets the PDF-sized ceiling: its base64 outputs are most
    // of the file and none of the rendered text, so the text caps below
    // are the ones that should decide.
    const notebook = file.name.toLowerCase().endsWith(".ipynb");
    if (file.size > (notebook ? MAX_PDF_BYTES : MAX_TEXT_ATTACHMENT_CHARS * 4)) {
      refused.push(
        notebook
          ? `"${file.name}" is too large to attach (over 16 MB).`
          : `"${file.name}" is too large to attach (over ${String(Math.round(MAX_TEXT_ATTACHMENT_CHARS / 1000))}k characters of text).`,
      );
      continue;
    }
    let content: string;
    try {
      content = await file.text();
    } catch {
      refused.push(`"${file.name}" could not be read.`);
      continue;
    }
    let derived = false;
    if (notebook) {
      const rendered = renderNotebook(content);
      if (rendered !== null) {
        content = rendered;
        derived = true;
      }
    }
    if (content.length === 0) {
      refused.push(`"${file.name}" is empty, so there was nothing to attach.`);
    } else if (looksBinary(content)) {
      refused.push(`"${file.name}" looks like a binary file, not text, so it was not attached.`);
    } else if (content.length > MAX_TEXT_ATTACHMENT_CHARS && !derived) {
      refused.push(
        `"${file.name}" is too large to attach (${String(Math.round(content.length / 1000))}k characters; the limit is ${String(Math.round(MAX_TEXT_ATTACHMENT_CHARS / 1000))}k).`,
      );
    } else if (derived && content.length > Math.min(MAX_TEXT_ATTACHMENT_CHARS, MAX_TEXT_ATTACHMENTS_TOTAL_CHARS - textChars)) {
      // A notebook's rendered text truncates like a PDF's extracted text
      // instead of refusing the whole file for its last cells.
      const room = Math.min(MAX_TEXT_ATTACHMENT_CHARS, MAX_TEXT_ATTACHMENTS_TOTAL_CHARS - textChars);
      if (room <= 0) {
        refused.push(`"${file.name}" was not attached: the attached text together passes the limit.`);
      } else {
        const kept = `${content.slice(0, room)}\n\n[Notebook truncated at ${String(room)} characters]`;
        nextTexts.push({ name: file.name, content: kept });
        textChars += kept.length;
      }
    } else if (textChars + content.length > MAX_TEXT_ATTACHMENTS_TOTAL_CHARS) {
      refused.push(
        `"${file.name}" was not attached: the attached text together passes ${String(Math.round(MAX_TEXT_ATTACHMENTS_TOTAL_CHARS / 1000))}k characters.`,
      );
    } else {
      nextTexts.push({ name: file.name, content });
      textChars += content.length;
    }
  }
  return { images: nextImages, texts: nextTexts, refused };
}
