/**
 * Reading the text out of a PDF without a parser dependency.
 *
 * Mainstream harnesses accept a PDF attachment; Roan refused one because
 * "a PDF needs a parser this app does not ship". This is the small honest
 * subset: content streams (plain or FlateDecode, inflated with the
 * platform's own DecompressionStream — present in Node and in the app's
 * webview), the text-showing operators (Tj, TJ, ', "), literal and hex
 * strings, and line moves (Td, TD, T*). That covers PDFs produced by
 * ordinary generators, which is most documents a person attaches.
 *
 * What it does not do, said plainly: scanned pages have no text to read
 * (the caller refuses those by name), encrypted PDFs stay shut, and a
 * font with a custom encoding and no ToUnicode map can come out garbled.
 * Nothing here guesses: a stream that will not inflate is skipped, and
 * no text at all is an empty string the caller turns into a refusal.
 */

/** Extracted text stops here; the caller says so when it truncates. */
export const MAX_PDF_TEXT_CHARS = 200_000;

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  for (const format of ["deflate", "deflate-raw"] as const) {
    try {
      const stream = new DecompressionStream(format);
      const body = format === "deflate" ? bytes : bytes.subarray(2, bytes.length - 4);
      const inflated = await new Response(
        new Blob([new Uint8Array(body)]).stream().pipeThrough(stream),
      ).arrayBuffer();
      return new Uint8Array(inflated);
    } catch {
      // Try the next spelling; a stream that fits neither is skipped.
    }
  }
  return null;
}

/** One literal string's bytes, escapes resolved, starting after "(". */
function literalString(source: string, start: number): { bytes: number[]; end: number } {
  const bytes: number[] = [];
  let depth = 1;
  let i = start;
  while (i < source.length && depth > 0) {
    const char = source[i] ?? "";
    if (char === "\\") {
      const next = source[i + 1] ?? "";
      const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
      if (next in escapes) {
        bytes.push(escapes[next] ?? 0);
        i += 2;
      } else if (/[0-7]/.test(next)) {
        let octal = "";
        let j = i + 1;
        while (j < source.length && octal.length < 3 && /[0-7]/.test(source[j] ?? "")) {
          octal += source[j];
          j += 1;
        }
        bytes.push(Number.parseInt(octal, 8) & 0xff);
        i = j;
      } else if (next === "\n" || next === "\r") {
        i += next === "\r" && source[i + 2] === "\n" ? 3 : 2;
      } else {
        bytes.push(next.charCodeAt(0) & 0xff);
        i += 2;
      }
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        i += 1;
        break;
      }
    }
    bytes.push(char.charCodeAt(0) & 0xff);
    i += 1;
  }
  return { bytes, end: i };
}

/** String bytes as text: UTF-16BE when it wears the BOM or the zero pattern. */
function decodeBytes(bytes: readonly number[]): string {
  const utf16 =
    (bytes[0] === 0xfe && bytes[1] === 0xff) ||
    (bytes.length >= 4 && bytes[0] === 0 && bytes[2] === 0 && bytes[1] !== 0);
  if (utf16) {
    let out = "";
    for (let i = bytes[0] === 0xfe ? 2 : 0; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    }
    return out;
  }
  return String.fromCharCode(...bytes);
}

/** The text one content stream shows, in showing order. */
function textOfContentStream(source: string): string {
  let out = "";
  let pending: string[] = [];
  let i = 0;
  const flush = (newline: boolean): void => {
    if (pending.length > 0) {
      out += pending.join("");
      pending = [];
    }
    if (newline && out.length > 0 && !out.endsWith("\n")) out += "\n";
  };
  while (i < source.length) {
    const char = source[i] ?? "";
    if (char === "(") {
      const { bytes, end } = literalString(source, i + 1);
      pending.push(decodeBytes(bytes));
      i = end;
      continue;
    }
    if (char === "<" && source[i + 1] !== "<") {
      const close = source.indexOf(">", i + 1);
      if (close === -1) break;
      const hex = source.slice(i + 1, close).replace(/[^0-9a-fA-F]/g, "");
      const bytes: number[] = [];
      for (let j = 0; j + 1 < hex.length; j += 2) bytes.push(Number.parseInt(hex.slice(j, j + 2), 16));
      if (hex.length % 2 === 1) bytes.push(Number.parseInt(`${hex.slice(-1)}0`, 16));
      pending.push(decodeBytes(bytes));
      i = close + 1;
      continue;
    }
    const word = /^[A-Za-z*'""]+/.exec(source.slice(i, i + 8));
    if (word !== null) {
      const operator = word[0];
      if (operator === "Tj" || operator === "TJ") flush(false);
      else if (operator === "'" || operator === '"') flush(true);
      else if (operator === "Td" || operator === "TD" || operator === "T*") flush(true);
      else if (operator === "ET") flush(true);
      i += operator.length;
      continue;
    }
    i += 1;
  }
  flush(true);
  return out;
}

/**
 * The readable text of a PDF, or "" when there is none to read (scanned,
 * encrypted, or not a PDF at all — the header decides).
 */
export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const whole = latin1(bytes);
  if (!whole.startsWith("%PDF-")) return "";
  if (/\/Encrypt\b/.test(whole.slice(0, 65_536))) return "";
  const pages: string[] = [];
  let cursor = 0;
  for (;;) {
    const start = whole.indexOf("stream", cursor);
    if (start === -1) break;
    // "endstream" contains "stream"; only a stream keyword after a dict counts.
    if (whole.slice(start - 3, start) === "end") {
      cursor = start + 6;
      continue;
    }
    let dataStart = start + 6;
    if (whole[dataStart] === "\r") dataStart += 1;
    if (whole[dataStart] === "\n") dataStart += 1;
    const end = whole.indexOf("endstream", dataStart);
    if (end === -1) break;
    cursor = end + 9;
    const dict = whole.slice(Math.max(0, start - 1024), start);
    // Image and font streams carry no shown text; only content is read.
    if (/\/Subtype\s*\/Image|\/FontFile/.test(dict)) continue;
    const raw = bytes.subarray(dataStart, end);
    const trimmed = raw.length > 0 && raw[raw.length - 1] === 10 ? raw.subarray(0, raw.length - 1) : raw;
    const content = /FlateDecode/.test(dict) ? await inflate(trimmed) : trimmed;
    if (content === null) continue;
    const text = textOfContentStream(latin1(content)).trim();
    if (text.length > 0) pages.push(text);
    if (pages.join("\n\n").length > MAX_PDF_TEXT_CHARS) break;
  }
  return pages.join("\n\n").slice(0, MAX_PDF_TEXT_CHARS).trim();
}
