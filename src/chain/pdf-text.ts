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
 *
 * The input is an untrusted file, so every stage is bounded: the file
 * itself, each stream's inflated size (a small FlateDecode stream can
 * expand to gigabytes), the stream count, and the extracted text.
 * Malformed and truncated files degrade to the text that is there —
 * never a throw, never a hang.
 */

/** Extracted text stops here; the caller says so when it truncates. */
export const MAX_PDF_TEXT_CHARS = 200_000;
/** Past this the file is not read at all; callers refuse it by name. */
export const MAX_PDF_BYTES = 64 * 1024 * 1024;
const MAX_STREAM_BYTES = 2 * 1024 * 1024;
const MAX_STREAMS = 2_000;

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

/**
 * Inflate, bounded: reading stops at the cap and the partial content is
 * parsed as-is, so a decompression bomb costs the cap, not the device.
 */
async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  for (const format of ["deflate", "deflate-raw"] as const) {
    try {
      const stream = new DecompressionStream(format);
      const body = format === "deflate" ? bytes : bytes.subarray(2, bytes.length - 4);
      const reader = new Blob([new Uint8Array(body)]).stream().pipeThrough(stream).getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value !== undefined) {
          chunks.push(value);
          total += value.length;
          if (total >= MAX_STREAM_BYTES) {
            await reader.cancel().catch(() => undefined);
            break;
          }
        }
      }
      const out = new Uint8Array(Math.min(total, MAX_STREAM_BYTES));
      let at = 0;
      for (const chunk of chunks) {
        const take = Math.min(chunk.length, out.length - at);
        out.set(chunk.subarray(0, take), at);
        at += take;
        if (at >= out.length) break;
      }
      return out;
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
      } else if (next === "") {
        i += 1;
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

/** WinAnsiEncoding's printable range where Latin-1 has controls. */
const WIN_ANSI: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†",
  0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹", 0x8c: "Œ",
  0x8e: "Ž", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•",
  0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›",
  0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

/** String bytes as text: UTF-16 (either BOM, or the zero pattern), else WinAnsi. */
function decodeBytes(bytes: readonly number[]): string {
  const beBom = bytes[0] === 0xfe && bytes[1] === 0xff;
  const leBom = bytes[0] === 0xff && bytes[1] === 0xfe;
  const bePattern = bytes.length >= 4 && bytes[0] === 0 && bytes[2] === 0 && bytes[1] !== 0;
  const lePattern = bytes.length >= 4 && bytes[1] === 0 && bytes[3] === 0 && bytes[0] !== 0;
  if (beBom || leBom || bePattern || lePattern) {
    const little = leBom || (!beBom && lePattern && !bePattern);
    let out = "";
    for (let i = beBom || leBom ? 2 : 0; i + 1 < bytes.length; i += 2) {
      const a = bytes[i] ?? 0;
      const b = bytes[i + 1] ?? 0;
      out += String.fromCharCode(little ? (b << 8) | a : (a << 8) | b);
    }
    return out;
  }
  // Chunked: spreading a huge literal string into fromCharCode overflows
  // the call stack (a 200k-character string in one Tj did exactly that).
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.slice(i, i + 8192));
  }
  return out.replace(/[\u0080-\u009f]/g, (char) => WIN_ANSI[char.charCodeAt(0)] ?? "\ufffd");
}

/** The text one content stream shows, in showing order. */
function textOfContentStream(source: string): string {
  let out = "";
  let pending: string[] = [];
  let i = 0;
  let inArray = 0;
  // A TJ kerning number at or below this is a word gap the generator
  // left as spacing instead of a space character.
  let kernGap = false;
  const flush = (newline: boolean): void => {
    if (pending.length > 0) {
      out += pending.join("");
      pending = [];
    }
    if (newline && out.length > 0 && !out.endsWith("\n")) out += "\n";
  };
  const show = (text: string): void => {
    const last = pending[pending.length - 1] ?? "";
    if (kernGap && pending.length > 0 && !last.endsWith(" ") && !text.startsWith(" ")) {
      pending.push(" ");
    }
    kernGap = false;
    pending.push(text);
  };
  while (i < source.length) {
    const char = source[i] ?? "";
    if (char === "(") {
      const { bytes, end } = literalString(source, i + 1);
      show(decodeBytes(bytes));
      i = end;
      continue;
    }
    if (char === "<" && source[i + 1] !== "<") {
      const close = source.indexOf(">", i + 1);
      // An unterminated hex string in a truncated stream still shows.
      const hex = source.slice(i + 1, close === -1 ? source.length : close).replace(/[^0-9a-fA-F]/g, "");
      const bytes: number[] = [];
      for (let j = 0; j + 1 < hex.length; j += 2) bytes.push(Number.parseInt(hex.slice(j, j + 2), 16));
      if (hex.length % 2 === 1) bytes.push(Number.parseInt(`${hex.slice(-1)}0`, 16));
      show(decodeBytes(bytes));
      i = close === -1 ? source.length : close + 1;
      continue;
    }
    if (char === "[") inArray += 1;
    if (char === "]") inArray = Math.max(0, inArray - 1);
    if (inArray > 0 && /[-\d]/.test(char)) {
      const number = /^-?\d+(?:\.\d+)?/.exec(source.slice(i, i + 16));
      if (number !== null) {
        if (Number.parseFloat(number[0]) <= -250) kernGap = true;
        i += number[0].length;
        continue;
      }
    }
    const word = /^[A-Za-z*'"]+/.exec(source.slice(i, i + 8));
    if (word !== null) {
      const operator = word[0];
      if (operator === "Tj" || operator === "TJ") flush(false);
      else if (operator === "'" || operator === '"') {
        // Move to the next line, then show: the newline comes first.
        const shown = pending.join("");
        pending = [];
        if (out.length > 0 && !out.endsWith("\n")) out += "\n";
        out += shown;
      } else if (operator === "Td" || operator === "TD" || operator === "T*" || operator === "ET") {
        flush(true);
      }
      i += operator.length;
      continue;
    }
    i += 1;
  }
  flush(true);
  // Garbled encodings leave NULs and controls; they are not text.
  return out.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
}

/**
 * The readable text of a PDF, or "" when there is none to read (scanned,
 * encrypted, or not a PDF at all — the header decides).
 */
export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  if (bytes.length === 0 || bytes.length > MAX_PDF_BYTES) return "";
  const whole = latin1(bytes);
  // The header may sit after a little junk (mail gateways, concatenation);
  // the spec's own readers scan the first kilobyte for it.
  const header = whole.slice(0, 1024).indexOf("%PDF-");
  if (header === -1) return "";
  // /Encrypt lives in the trailer, at the end of a large file — checking
  // only the head let an encrypted PDF through to garbage extraction.
  const trailer = whole.slice(Math.max(0, whole.length - 65_536));
  if (/\/Encrypt\b/.test(whole.slice(0, 65_536)) || /\/Encrypt\b/.test(trailer)) return "";
  const pages: string[] = [];
  let total = 0;
  let streams = 0;
  let cursor = header;
  for (;;) {
    const start = whole.indexOf("stream", cursor);
    if (start === -1 || streams >= MAX_STREAMS) break;
    // "endstream" contains "stream"; only a stream keyword after a dict counts.
    if (whole.slice(start - 3, start) === "end") {
      cursor = start + 6;
      continue;
    }
    streams += 1;
    let dataStart = start + 6;
    if (whole[dataStart] === "\r") dataStart += 1;
    if (whole[dataStart] === "\n") dataStart += 1;
    // The dictionary belongs to this object: bound it by the previous
    // stream's end, so an earlier object's /FlateDecode or /Image does
    // not bleed into this one and lose (or invent) its text.
    const dictStart = Math.max(
      whole.lastIndexOf("endstream", start) + 9,
      whole.lastIndexOf(" obj", start),
      start - 8192,
      0,
    );
    const dict = whole.slice(dictStart, start);
    // A direct /Length is exact: content may itself contain the word
    // "endstream" (shown text does), which a keyword search truncates.
    const lengthMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    const declared = lengthMatch === null ? -1 : Number.parseInt(lengthMatch[1] ?? "0", 10);
    let end: number;
    if (declared >= 0 && dataStart + declared <= bytes.length) {
      end = dataStart + declared;
      cursor = end;
    } else {
      const found = whole.indexOf("endstream", dataStart);
      // A truncated final stream still holds its text; read to the end.
      end = found === -1 ? bytes.length : found;
      cursor = found === -1 ? bytes.length : found + 9;
    }
    // Image, font, metadata and object/xref streams carry no shown text.
    if (/\/Subtype\s*\/Image|\/FontFile|\/Type\s*\/(?:Metadata|ObjStm|XRef)\b/.test(dict)) continue;
    const raw = bytes.subarray(dataStart, Math.min(end, dataStart + MAX_STREAM_BYTES));
    // Without a declared length the newline before `endstream` is the
    // keyword's, not the stream's; with one, every byte is the stream's.
    const trimmed =
      declared < 0 && raw.length > 0 && raw[raw.length - 1] === 10 ? raw.subarray(0, raw.length - 1) : raw;
    const content = /FlateDecode/.test(dict) ? await inflate(trimmed) : trimmed;
    if (content === null) continue;
    const text = textOfContentStream(latin1(content)).trim();
    if (text.length > 0) {
      pages.push(text);
      total += text.length + 2;
    }
    if (total > MAX_PDF_TEXT_CHARS) break;
  }
  return pages.join("\n\n").slice(0, MAX_PDF_TEXT_CHARS).trim();
}
