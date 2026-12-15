/**
 * Property suite: QR codeword construction (byte mode, level M).
 *
 * The matrix-level contract lives in qr.property.test.ts; this half pins
 * the bytes underneath it over seeded payloads: padded data codewords
 * decode back to mode, length and payload followed by EC/11 pads, and
 * interleaved blocks deinterleave to the data with zero Reed-Solomon
 * syndromes. The seeded PRNG is copied from the matrix suite — the web
 * bundle cannot import the daemon's test harness.
 */
import { describe, expect, it } from "vitest";

import { _dataForTest, _interleavedForTest, qrVersionFor } from "./qr.js";

/** Deterministic PRNG (mulberry32), same construction as src/testing. */
class Rng {
  private state: number;
  constructor(seed: number) { this.state = seed >>> 0; }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)] as T;
  }
}

function check<T>(seed: number, runs: number, gen: (rng: Rng) => T, assertCase: (value: T) => void): void {
  const rng = new Rng(seed);
  for (let index = 0; index < runs; index++) {
    const value = gen(rng);
    try {
      assertCase(value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`property failed: seed=${String(seed)} case=${String(index)}: ${message}`);
    }
  }
}

const ALPHABET = [..."abcXYZ019 -_/:.?=&", "é", "€", "漢", "😀", "\n"];

function genText(rng: Rng, maxLength: number): string {
  return Array.from({ length: rng.int(0, maxLength) }, () => rng.pick(ALPHABET)).join("");
}

// EC level M block table (spec values), the oracle for deinterleaving.
const ECC_PER_BLOCK = [
  0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26,
  26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];
const NUM_BLOCKS = [
  0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17,
  18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];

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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255] as number;
}

function gfMultiply(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] as number) + (GF_LOG[b] as number)] as number;
}

describe("property: codeword construction", () => {
  it("padded data codewords decode back to mode, length and payload, then EC/11 pads", () => {
    check(0x9e06, 80, (rng) => genText(rng, 300), (text) => {
      const bytes = new TextEncoder().encode(text);
      const version = qrVersionFor(bytes.length) as number;
      const codewords = _dataForTest(bytes, version);
      const bits = codewords.flatMap((byte) =>
        Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
      const read = (from: number, length: number): number =>
        bits.slice(from, from + length).reduce((acc, bit) => (acc << 1) | bit, 0);
      expect(read(0, 4)).toBe(0b0100);
      const countBits = version <= 9 ? 8 : 16;
      expect(read(4, countBits)).toBe(bytes.length);
      for (const [index, byte] of bytes.entries()) {
        expect(read(4 + countBits + index * 8, 8)).toBe(byte);
      }
      const payloadEnd = 4 + countBits + bytes.length * 8;
      const terminator = Math.min(4, bits.length - payloadEnd);
      expect(bits.slice(payloadEnd, payloadEnd + terminator).every((bit) => bit === 0)).toBe(true);
      const padStart = Math.ceil((payloadEnd + terminator) / 8);
      for (let i = padStart; i < codewords.length; i++) {
        expect(codewords[i]).toBe((i - padStart) % 2 === 0 ? 0xec : 0x11);
      }
    });
  });

  it("interleaved blocks deinterleave to the data and have zero RS syndromes", () => {
    check(0x9e07, 60, (rng) => genText(rng, 500), (text) => {
      const bytes = new TextEncoder().encode(text);
      const version = qrVersionFor(bytes.length) as number;
      const data = _dataForTest(bytes, version);
      const interleaved = _interleavedForTest(data, version);
      const numBlocks = NUM_BLOCKS[version] as number;
      const eccLength = ECC_PER_BLOCK[version] as number;
      expect(interleaved.length).toBe(data.length + numBlocks * eccLength);
      // Deinterleave: data columns first (long blocks carry one extra
      // data codeword), then ECC columns.
      const shortData = Math.floor(data.length / numBlocks);
      const longBlocks = data.length % numBlocks;
      const blocks: number[][] = Array.from({ length: numBlocks }, () => []);
      let cursor = 0;
      for (let column = 0; column <= shortData; column++) {
        for (let block = 0; block < numBlocks; block++) {
          const isLong = block >= numBlocks - longBlocks;
          if (column < shortData || isLong) blocks[block]?.push(interleaved[cursor++] as number);
        }
      }
      for (let column = 0; column < eccLength; column++) {
        for (let block = 0; block < numBlocks; block++) {
          blocks[block]?.push(interleaved[cursor++] as number);
        }
      }
      expect(cursor).toBe(interleaved.length);
      const recovered = blocks.flatMap((block, index) =>
        block.slice(0, shortData + (index >= numBlocks - longBlocks ? 1 : 0)));
      expect(recovered).toEqual(data);
      // Syndrome: each block polynomial vanishes at alpha^0..alpha^(ecc-1).
      for (const block of blocks) {
        for (let root = 0; root < eccLength; root++) {
          let value = 0;
          for (const byte of block) {
            value = gfMultiply(value, GF_EXP[root] as number) ^ byte;
          }
          if (value !== 0) throw new Error(`syndrome root ${String(root)} is ${String(value)}, not 0`);
        }
      }
    });
  });
});
