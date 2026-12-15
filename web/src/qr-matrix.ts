import type { QrMatrix } from "./qr.js";

/**
 * Drawing a QR symbol from its interleaved codewords: function patterns,
 * data placement in the two-column zigzag, mask application and the
 * penalty rules that pick the mask, BCH format/version information.
 * Encoding (bytes to codewords) lives in qr.ts.
 */

type Grid = boolean[][];
type FunctionGrid = boolean[][];

function alignmentPositions(version: number, size: number): number[] {
  if (version === 1) return [];
  const num = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (num * 2 - 2)) * 2;
  const result = [6];
  let pos = size - 7;
  for (let i = 0; i < num - 1; i++) {
    result.splice(1, 0, pos);
    pos -= step;
  }
  return result;
}

class Canvas {
  readonly size: number;
  readonly modules: Grid;
  private readonly isFunction: FunctionGrid;

  constructor(readonly version: number) {
    this.size = version * 4 + 17;
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.isFunction = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.drawFunctionPatterns();
  }

  private set(x: number, y: number, dark: boolean): void {
    if (x < 0 || x >= this.size || y < 0 || y >= this.size) return;
    const row = this.modules[y];
    const fn = this.isFunction[y];
    if (row !== undefined) row[x] = dark;
    if (fn !== undefined) fn[x] = true;
  }

  private drawFunctionPatterns(): void {
    const { size, version } = this;
    // Timing patterns.
    for (let i = 0; i < size; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    // Finder patterns with separators.
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          this.set(cx + dx, cy + dy, dist !== 2 && dist !== 4);
        }
      }
    }
    // Alignment patterns, skipping the three finder corners.
    const positions = alignmentPositions(version, size);
    for (const [i, cy] of positions.entries()) {
      for (const [j, cx] of positions.entries()) {
        const corner =
          (i === 0 && j === 0) ||
          (i === 0 && j === positions.length - 1) ||
          (i === positions.length - 1 && j === 0);
        if (corner) continue;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }
    // Reserve format information (drawn for real once the mask is known)
    // and version information for version 7 and up.
    this.drawFormat(0);
    if (version >= 7) this.drawVersion();
  }

  private drawFormat(mask: number): void {
    const { size } = this;
    // EC level M has format bits 00; BCH(15,5) with generator 0x537,
    // masked with 0x5412.
    const data = mask; // (0 << 3) | mask
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, size - 15 + i, bit(i));
    this.set(8, size - 8, true); // the always-dark module
  }

  private drawVersion(): void {
    const { size, version } = this;
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      this.set(size - 11 + (i % 3), Math.floor(i / 3), dark);
      this.set(Math.floor(i / 3), size - 11 + (i % 3), dark);
    }
  }

  /** Place codeword bits in the zigzag, then apply one mask. */
  place(codewords: readonly number[], mask: number): void {
    const { size } = this;
    let bitIndex = 0;
    const totalBits = codewords.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (this.isFunction[y]?.[x] === true) continue;
          let dark = false;
          if (bitIndex < totalBits) {
            dark = (((codewords[bitIndex >>> 3] ?? 0) >>> (7 - (bitIndex & 7))) & 1) !== 0;
            bitIndex++;
          }
          if (maskApplies(mask, x, y)) dark = !dark;
          const row = this.modules[y];
          if (row !== undefined) row[x] = dark;
        }
      }
    }
    this.drawFormat(mask);
  }
}

function maskApplies(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

/** Finder-like pattern count from the last seven run lengths. */
function finderPatternCount(history: readonly number[]): number {
  const n = history[1] ?? 0;
  const core =
    n > 0 &&
    history[2] === n &&
    history[3] === n * 3 &&
    history[4] === n &&
    history[5] === n;
  if (!core) return 0;
  let count = 0;
  if ((history[0] ?? 0) >= n * 4 && (history[6] ?? 0) >= n) count++;
  if ((history[6] ?? 0) >= n * 4 && (history[0] ?? 0) >= n) count++;
  return count;
}

function addRunHistory(runLength: number, history: number[], size: number): void {
  // A light border of `size` modules is assumed before the first run.
  const length = (history[0] ?? 0) === 0 ? runLength + size : runLength;
  history.pop();
  history.unshift(length);
}

/** Penalty rules 1 and 3 along one row or column. */
function linePenalty(line: readonly boolean[], size: number): number {
  let score = 0;
  let runColor = false;
  let runLength = 0;
  const history = new Array<number>(7).fill(0);
  for (const cell of line) {
    if (cell === runColor) {
      runLength++;
      if (runLength === 5) score += 3;
      else if (runLength > 5) score += 1;
    } else {
      addRunHistory(runLength, history, size);
      if (!runColor) score += finderPatternCount(history) * 40;
      runColor = cell;
      runLength = 1;
    }
  }
  // Terminate: a trailing dark run, then the light border.
  if (runColor) {
    addRunHistory(runLength, history, size);
    runLength = 0;
  }
  addRunHistory(runLength + size, history, size);
  score += finderPatternCount(history) * 40;
  return score;
}

/** The four ISO penalty rules; lower is a better mask. */
export function _penaltyForTest(modules: Grid): number {
  const size = modules.length;
  let score = 0;
  for (let y = 0; y < size; y++) score += linePenalty(modules[y] ?? [], size);
  for (let x = 0; x < size; x++) {
    score += linePenalty(modules.map((row) => row[x] ?? false), size);
  }
  // Rule 2: 2x2 blocks of one colour.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y]?.[x];
      if (c === modules[y]?.[x + 1] && c === modules[y + 1]?.[x] && c === modules[y + 1]?.[x + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: balance of dark modules, in steps of five percent from half.
  const dark = modules.flat().filter(Boolean).length;
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  score += Math.max(0, k) * 10;
  return score;
}

/** Draw the symbol, trying every mask and keeping the lowest penalty. */
export function drawMatrix(
  version: number,
  codewords: readonly number[],
  onlyMask?: number,
): QrMatrix {
  let best: QrMatrix | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    if (onlyMask !== undefined && mask !== onlyMask) continue;
    const canvas = new Canvas(version);
    canvas.place(codewords, mask);
    const score = _penaltyForTest(canvas.modules);
    if (score < bestScore) {
      bestScore = score;
      best = { version, size: canvas.size, modules: canvas.modules };
    }
  }
  if (best === null) throw new Error("QR mask selection produced no symbol");
  return best;
}
