/**
 * A hand-rolled property-test harness: seeded PRNG, small generators and a
 * runner that reports a reproducible counterexample. No dependency — the
 * suites that use it state an invariant, generate many cases from a fixed
 * seed, and fail with the seed, the case index and the (greedily shrunk)
 * case, so a failure replays exactly on every machine.
 *
 * Shrinking is deliberately simple: a suite may offer smaller candidates
 * for a failing case and the runner keeps the first candidate that still
 * fails, bounded, until none does. That is enough to turn "some 40-event
 * chain" into the two events that actually break the invariant.
 */

/** Deterministic PRNG (mulberry32): same seed, same cases, every run. */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Next float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Integer in [min, max], both ends included. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** True with probability `p` (default a coin flip). */
  bool(p = 0.5): boolean {
    return this.next() < p;
  }

  /** One element of a non-empty list. */
  pick<T>(items: readonly T[]): T {
    const item = items[this.int(0, items.length - 1)];
    if (item === undefined) throw new Error("Rng.pick: empty list");
    return item;
  }

  /** A shuffled copy; the input is never mutated. */
  shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const held = copy[i] as T;
      copy[i] = copy[j] as T;
      copy[j] = held;
    }
    return copy;
  }

  /** A random string over `alphabet`, length in [minLength, maxLength]. */
  string(alphabet: string, minLength: number, maxLength: number): string {
    const length = this.int(minLength, maxLength);
    let out = "";
    for (let i = 0; i < length; i++) out += alphabet[this.int(0, alphabet.length - 1)];
    return out;
  }

  /** `count` cases from a generator, for building one composite case. */
  array<T>(count: number, gen: (rng: Rng, index: number) => T): T[] {
    return Array.from({ length: count }, (_, index) => gen(this, index));
  }
}

export interface PropertyOptions<T> {
  /** Fixed seed: the whole point. Change it only to add coverage. */
  readonly seed: number;
  /** How many generated cases to check. */
  readonly runs: number;
  /**
   * Smaller candidates for a failing case, simplest first. The runner
   * greedily keeps any candidate that still fails. Omit for no shrinking.
   */
  readonly shrink?: (value: T) => Iterable<T>;
}

function describe(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text.slice(0, 2_000);
  } catch {
    return String(value);
  }
}

/**
 * Runs `check` over `runs` generated cases. `check` asserts the invariant
 * (node:assert inside is fine); the first failure is rethrown with the
 * seed, case index and shrunk case attached, so it reproduces exactly.
 */
export function checkProperty<T>(
  options: PropertyOptions<T>,
  generate: (rng: Rng, index: number) => T,
  check: (value: T) => void,
): void {
  const rng = new Rng(options.seed);
  for (let index = 0; index < options.runs; index++) {
    const value = generate(rng, index);
    try {
      check(value);
    } catch (error) {
      let shrunk = value;
      if (options.shrink !== undefined) {
        for (let step = 0; step < 200; step++) {
          let improved = false;
          for (const candidate of options.shrink(shrunk)) {
            try {
              check(candidate);
            } catch {
              shrunk = candidate;
              improved = true;
              break;
            }
          }
          if (!improved) break;
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `property failed: seed=${String(options.seed)} case=${String(index)} ` +
          `of ${String(options.runs)}\ncase: ${describe(value)}\n` +
          (shrunk === value ? "" : `shrunk: ${describe(shrunk)}\n`) +
          `invariant: ${message}`,
      );
    }
  }
}

/** Shrink candidates for a list case: drop each element, then each half. */
export function shrinkList<T>(items: readonly T[]): T[][] {
  const candidates: T[][] = [];
  if (items.length > 1) {
    candidates.push(items.slice(0, Math.floor(items.length / 2)));
    candidates.push(items.slice(Math.floor(items.length / 2)));
  }
  for (let i = 0; i < items.length; i++) {
    candidates.push([...items.slice(0, i), ...items.slice(i + 1)]);
  }
  return candidates;
}
