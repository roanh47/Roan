import { describe, expect, it } from "vitest";

import { encodeQr, qrVersionFor } from "./qr.js";

/**
 * Golden vectors generated with the reference qrcodegen implementation
 * (byte mode, EC level M, no EC boosting) and checked module for module.
 * They pin the whole pipeline: data codewords, Reed-Solomon, interleaving,
 * placement, mask choice and format information.
 */
const HELLO_WORLD = [
  "111111101100101111111",
  "100000100001001000001",
  "101110100101001011101",
  "101110101001001011101",
  "101110101110101011101",
  "100000101001001000001",
  "111111101010101111111",
  "000000001001100000000",
  "100010111111011111001",
  "000100001011100001111",
  "001111110011011010010",
  "111110001100010000000",
  "111110101010101100110",
  "000000001010111101011",
  "111111101110101011010",
  "100000100101110110011",
  "101110101101011000110",
  "101110100100100011011",
  "101110100111000111000",
  "100000100001010000000",
  "111111101111111110101",
];

function rows(text: string): string[] {
  return encodeQr(text).modules.map((row) => row.map((dark) => (dark ? "1" : "0")).join(""));
}

describe("encodeQr", () => {
  it("matches the reference matrix for HELLO WORLD (version 1-M)", () => {
    const qr = encodeQr("HELLO WORLD");
    expect(qr.version).toBe(1);
    expect(qr.size).toBe(21);
    expect(rows("HELLO WORLD")).toEqual(HELLO_WORLD);
  });

  it("picks the smallest fitting version", () => {
    expect(qrVersionFor(14)).toBe(1); // 14 bytes is the 1-M byte capacity
    expect(qrVersionFor(15)).toBe(2);
    expect(qrVersionFor(213)).toBe(10);
    expect(qrVersionFor(214)).toBe(11);
    expect(encodeQr("x".repeat(200)).version).toBe(10);
    expect(encodeQr("x".repeat(300)).version).toBe(13);
  });

  it("encodes UTF-8 bytes, not UTF-16 code units", () => {
    // 8 euro signs are 24 UTF-8 bytes: version 2, not version 1.
    expect(encodeQr("€".repeat(8)).version).toBe(2);
  });

  it("refuses text beyond version 40-M", () => {
    expect(qrVersionFor(3000)).toBeNull();
    expect(() => encodeQr("x".repeat(3000))).toThrow(/does not fit/);
  });

  it("finder patterns and the dark module are where the spec puts them", () => {
    const qr = encodeQr("invite");
    expect(qr.modules[0]?.slice(0, 7)).toEqual([true, true, true, true, true, true, true]);
    expect(qr.modules[qr.size - 8]?.[8]).toBe(true);
  });
});
