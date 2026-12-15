/**
 * Property suite: the hand-rolled QR encoder (byte mode, level M).
 *
 * Golden vectors pin two matrices exactly; this suite pins the contract
 * over many seeded payloads: smallest fitting version, square boolean
 * matrix of the spec size, finder/timing/dark-module placement, format
 * and version information that decodes as valid BCH with EC level M,
 * determinism and injectivity. The codeword level (payload decode,
 * Reed-Solomon syndromes) is qr-codewords.property.test.ts. The web
 * bundle cannot
 * import the daemon's test harness, so the seeded PRNG is copied here.
 */
import { describe, expect, it } from "vitest";

import { encodeQr, qrVersionFor, type QrMatrix } from "./qr.js";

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

function moduleAt(qr: QrMatrix, x: number, y: number): boolean {
  return qr.modules[y]?.[x] ?? false;
}

/** The 15 format bits, read from both copies the spec places them in. */
function formatBits(qr: QrMatrix): [number, number] {
  let first = 0;
  let second = 0;
  for (let i = 0; i <= 5; i++) if (moduleAt(qr, 8, i)) first |= 1 << i;
  if (moduleAt(qr, 8, 7)) first |= 1 << 6;
  if (moduleAt(qr, 8, 8)) first |= 1 << 7;
  if (moduleAt(qr, 7, 8)) first |= 1 << 8;
  for (let i = 9; i < 15; i++) if (moduleAt(qr, 14 - i, 8)) first |= 1 << i;
  for (let i = 0; i < 8; i++) if (moduleAt(qr, qr.size - 1 - i, 8)) second |= 1 << i;
  for (let i = 8; i < 15; i++) if (moduleAt(qr, 8, qr.size - 15 + i)) second |= 1 << i;
  return [first, second];
}

/** True when `value` is a multiple of the BCH generator polynomial. */
function bchValid(value: number, generator: number, degree: number, totalBits: number): boolean {
  let remainder = value;
  for (let i = totalBits - 1; i >= degree; i--) {
    if ((remainder >>> i) & 1) remainder ^= generator << (i - degree);
  }
  return remainder === 0;
}

describe("property: encodeQr matrix contract", () => {
  it("smallest fitting version, spec size, square boolean matrix, deterministic", () => {
    check(0x9e01, 40, (rng) => genText(rng, 120), (text) => {
      const qr = encodeQr(text);
      const byteLength = new TextEncoder().encode(text).length;
      expect(qr.version).toBe(qrVersionFor(byteLength));
      expect(qr.size).toBe(qr.version * 4 + 17);
      expect(qr.modules).toHaveLength(qr.size);
      for (const row of qr.modules) {
        expect(row).toHaveLength(qr.size);
        for (const cell of row) if (typeof cell !== "boolean") throw new Error("non-boolean module");
      }
      const again = encodeQr(text);
      const rows = (m: QrMatrix): string => m.modules.map((row) => row.map((d) => (d ? "1" : "0")).join("")).join("/");
      if (rows(again) !== rows(qr)) throw new Error("same text, different matrix");
    });
  });

  it("finder patterns, separators, timing and the dark module are spec-placed", () => {
    check(0x9e02, 50, (rng) => genText(rng, 250), (text) => {
      const qr = encodeQr(text);
      for (const [cx, cy] of [[3, 3], [qr.size - 4, 3], [3, qr.size - 4]] as const) {
        for (let dy = -4; dy <= 4; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            const x = cx + dx;
            const y = cy + dy;
            if (x < 0 || y < 0 || x >= qr.size || y >= qr.size) continue;
            const dist = Math.max(Math.abs(dx), Math.abs(dy));
            if (moduleAt(qr, x, y) !== (dist !== 2 && dist !== 4)) {
              throw new Error(`finder module wrong at ${String(x)},${String(y)}`);
            }
          }
        }
      }
      for (let i = 8; i < qr.size - 8; i++) {
        expect(moduleAt(qr, i, 6)).toBe(i % 2 === 0);
        expect(moduleAt(qr, 6, i)).toBe(i % 2 === 0);
      }
      expect(moduleAt(qr, 8, qr.size - 8)).toBe(true);
    });
  });

  it("format information decodes as EC level M with a valid BCH, both copies", () => {
    check(0x9e03, 50, (rng) => genText(rng, 250), (text) => {
      const qr = encodeQr(text);
      const [first, second] = formatBits(qr);
      expect(second).toBe(first);
      const unmasked = first ^ 0x5412;
      expect(bchValid(unmasked, 0x537, 10, 15)).toBe(true);
      expect(unmasked >>> 13).toBe(0);
      expect((unmasked >>> 10) & 0b111).toBeLessThan(8);
    });
  });

  it("version information (version >= 7) decodes to the version, both copies", () => {
    check(0x9e04, 30, (rng) => genText(rng, 700), (text) => {
      const qr = encodeQr(text);
      if (qr.version < 7) return;
      let first = 0;
      let second = 0;
      for (let i = 0; i < 18; i++) {
        if (moduleAt(qr, qr.size - 11 + (i % 3), Math.floor(i / 3))) first |= 1 << i;
        if (moduleAt(qr, Math.floor(i / 3), qr.size - 11 + (i % 3))) second |= 1 << i;
      }
      expect(second).toBe(first);
      expect(first >>> 12).toBe(qr.version);
      expect(bchValid(first, 0x1f25, 12, 18)).toBe(true);
    });
  });

  it("distinct payloads give distinct matrices", () => {
    check(0x9e05, 50, (rng) => {
      const length = rng.int(1, 120);
      const a = Array.from({ length }, () => rng.pick(ALPHABET)).join("");
      const b = Array.from({ length }, () => rng.pick(ALPHABET)).join("");
      return { a, b };
    }, ({ a, b }) => {
      if (a === b) return;
      expect(encodeQr(a).modules).not.toEqual(encodeQr(b).modules);
    });
  });
});

describe("property: version selection", () => {
  it("qrVersionFor is monotone and each version boundary is exact", () => {
    let previous = 1;
    for (let bytes = 0; bytes <= 2331; bytes++) {
      const version = qrVersionFor(bytes);
      expect(version).not.toBeNull();
      expect(version as number).toBeGreaterThanOrEqual(previous);
      previous = version as number;
    }
    expect(previous).toBe(40);
    expect(qrVersionFor(2332)).toBeNull();
    // Boundary payloads encode at exactly their version.
    const maxFor = new Map<number, number>();
    for (let bytes = 0; bytes <= 2331; bytes++) maxFor.set(qrVersionFor(bytes) as number, bytes);
    for (const version of [1, 9, 10, 40]) {
      const max = maxFor.get(version) as number;
      expect(encodeQr("x".repeat(max)).version).toBe(version);
      if (version < 40) expect(encodeQr("x".repeat(max + 1)).version).toBe(version + 1);
    }
    expect(() => encodeQr("x".repeat(2332))).toThrow(/does not fit/);
    expect(encodeQr("").version).toBe(1);
  });
});

