/**
 * A hand-rolled QR encoder: byte mode, error-correction level M, versions
 * 1-40, no dependencies. It exists for one job — showing the invite code as
 * a scannable square in the pairing UI — so it encodes UTF-8 bytes and
 * nothing else: no segment optimisation, no other EC levels.
 *
 * The construction is the standard one (ISO/IEC 18004): mode and length
 * bits, pad codewords, Reed-Solomon over GF(256) with primitive polynomial
 * 0x11D, block interleaving, function patterns, mask chosen by the four
 * penalty rules, BCH format and version information.
 */

import { drawMatrix } from "./qr-matrix.js";

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  /** modules[y][x], true is a dark module. No quiet zone; the view adds it. */
  readonly modules: readonly (readonly boolean[])[];
}

// EC level M, indexed by version (index 0 unused): ECC codewords per block
// and number of blocks. Data codewords are derived from the raw module count.
const ECC_PER_BLOCK = [
  0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26,
  26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];
const NUM_BLOCKS = [
  0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17,
  18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];

/** Data modules (bits) in a version, before ECC is carved out. */
function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function dataCodewords(version: number): number {
  return (
    Math.floor(rawDataModules(version) / 8) -
    (ECC_PER_BLOCK[version] ?? 0) * (NUM_BLOCKS[version] ?? 0)
  );
}

/** Bit length of the byte-mode payload (mode + count + data) at a version. */
function payloadBits(byteLength: number, version: number): number {
  return 4 + (version <= 9 ? 8 : 16) + byteLength * 8;
}

/** The smallest version that holds this many bytes at level M, or null. */
export function qrVersionFor(byteLength: number): number | null {
  for (let version = 1; version <= 40; version++) {
    if (payloadBits(byteLength, version) <= dataCodewords(version) * 8) return version;
  }
  return null;
}

/** Padded data codewords for the payload at a chosen version. */
function dataCodewordBytes(bytes: Uint8Array, version: number): number[] {
  const capacity = dataCodewords(version) * 8;
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const result: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | (bits[i + j] ?? 0);
    result.push(byte);
  }
  for (let pad = 0xec; result.length < dataCodewords(version); pad ^= 0xec ^ 0x11) {
    result.push(pad);
  }
  return result;
}

// GF(256) arithmetic for Reed-Solomon.
const GF_EXP = new Array<number>(512).fill(0);
const GF_LOG = new Array<number>(256).fill(0);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255] ?? 0;
}

function gfMultiply(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

/** Divisor polynomial coefficients for `degree` ECC codewords. */
function rsGenerator(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j] ?? 0, root);
      if (j + 1 < result.length) result[j] = (result[j] ?? 0) ^ (result[j + 1] ?? 0);
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function rsRemainder(data: readonly number[], generator: readonly number[]): number[] {
  const result = new Array<number>(generator.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    for (let i = 0; i < generator.length; i++) {
      result[i] = (result[i] ?? 0) ^ gfMultiply(generator[i] ?? 0, factor);
    }
  }
  return result;
}

/** Split into blocks, add ECC, interleave data then ECC codewords. */
function interleavedCodewords(data: readonly number[], version: number): number[] {
  const numBlocks = NUM_BLOCKS[version] ?? 1;
  const eccLength = ECC_PER_BLOCK[version] ?? 0;
  const totalCodewords = Math.floor(rawDataModules(version) / 8);
  const shortBlockLength = Math.floor(totalCodewords / numBlocks);
  const longBlocks = totalCodewords % numBlocks;
  const generator = rsGenerator(eccLength);
  const blocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const dataLength = shortBlockLength - eccLength + (i >= numBlocks - longBlocks ? 1 : 0);
    const block = data.slice(offset, offset + dataLength);
    offset += dataLength;
    const full = [...block, ...rsRemainder(block, generator)];
    // Short blocks get a dummy byte where long blocks carry their extra
    // data codeword, so every block lines up for interleaving; the dummy
    // is skipped again when the columns are read out below.
    if (i < numBlocks - longBlocks) full.splice(dataLength, 0, 0);
    blocks.push(full);
  }
  const result: number[] = [];
  const longest = Math.max(...blocks.map((block) => block.length));
  for (let i = 0; i < longest; i++) {
    for (const [index, block] of blocks.entries()) {
      // The short blocks have no codeword at the position where the long
      // blocks carry their extra data byte; that slot is skipped, not padded.
      if (i === shortBlockLength - eccLength && index < numBlocks - longBlocks) continue;
      const byte = block[i];
      if (byte !== undefined) result.push(byte);
    }
  }
  return result;
}

export { interleavedCodewords as _interleavedForTest, dataCodewordBytes as _dataForTest };

/**
 * Encode text as a QR matrix (byte mode, level M, smallest fitting version,
 * best mask). Throws when the text is too long for version 40-M.
 */
export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const version = qrVersionFor(bytes.length);
  if (version === null) {
    throw new Error(`text of ${String(bytes.length)} bytes does not fit in a QR code at level M`);
  }
  const codewords = interleavedCodewords(dataCodewordBytes(bytes, version), version);
  return drawMatrix(version, codewords);
}

