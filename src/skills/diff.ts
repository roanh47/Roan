/**
 * A small line diff for the approval screen: what approving this proposal
 * would change in the skill that already exists. Pure and capped — a skill
 * body is at most MAX_BODY_CHARS, and past the line cap the honest answer
 * is "too large to diff here", not a quadratic hang in the app.
 */

export type SkillDiffLineKind = "same" | "add" | "del";

export interface SkillDiffLine {
  readonly kind: SkillDiffLineKind;
  readonly text: string;
}

export interface SkillDiff {
  readonly lines: readonly SkillDiffLine[];
  readonly added: number;
  readonly removed: number;
  /** True when a side passed the line cap and no diff was computed. */
  readonly tooLarge: boolean;
}

const MAX_DIFF_LINES = 400;

function linesOf(text: string): string[] {
  const trimmed = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return trimmed.length === 0 ? [] : trimmed.split("\n");
}

/** LCS line diff of `before` (existing skill) against `after` (proposal). */
export function diffSkillText(before: string, after: string): SkillDiff {
  const oldLines = linesOf(before);
  const newLines = linesOf(after);
  if (oldLines.length > MAX_DIFF_LINES || newLines.length > MAX_DIFF_LINES) {
    return { lines: [], added: 0, removed: 0, tooLarge: true };
  }
  // lengths[i][j] = LCS length of oldLines[i..] and newLines[j..].
  const lengths: number[][] = Array.from({ length: oldLines.length + 1 }, () =>
    new Array<number>(newLines.length + 1).fill(0),
  );
  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      const row = lengths[i];
      const next = lengths[i + 1];
      if (row === undefined || next === undefined) continue;
      row[j] =
        oldLines[i] === newLines[j]
          ? (next[j + 1] ?? 0) + 1
          : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const lines: SkillDiffLine[] = [];
  let added = 0;
  let removed = 0;
  let i = 0;
  let j = 0;
  while (i < oldLines.length && j < newLines.length) {
    const oldLine = oldLines[i] ?? "";
    const newLine = newLines[j] ?? "";
    if (oldLine === newLine) {
      lines.push({ kind: "same", text: oldLine });
      i += 1;
      j += 1;
    } else if ((lengths[i + 1]?.[j] ?? 0) >= (lengths[i]?.[j + 1] ?? 0)) {
      lines.push({ kind: "del", text: oldLine });
      removed += 1;
      i += 1;
    } else {
      lines.push({ kind: "add", text: newLine });
      added += 1;
      j += 1;
    }
  }
  for (; i < oldLines.length; i += 1) {
    lines.push({ kind: "del", text: oldLines[i] ?? "" });
    removed += 1;
  }
  for (; j < newLines.length; j += 1) {
    lines.push({ kind: "add", text: newLines[j] ?? "" });
    added += 1;
  }
  return { lines, added, removed, tooLarge: false };
}
