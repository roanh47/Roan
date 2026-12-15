/**
 * A small, safe TeX subset for chat answers (ledger C09), without a
 * dependency. The parser turns the constructs models actually emit —
 * fractions, roots, super/subscripts, Greek letters and the common
 * operators — into a node tree React renders as text. Anything outside the
 * subset stays visible as its literal source: an honest `\mathbb{R}` beats
 * a silently wrong glyph, and no HTML string is ever built.
 */

export type MathNode =
  | { kind: "text"; text: string }
  | { kind: "row"; children: MathNode[] }
  | { kind: "sup"; base: MathNode; script: MathNode }
  | { kind: "sub"; base: MathNode; script: MathNode }
  | { kind: "frac"; top: MathNode; bottom: MathNode }
  | { kind: "sqrt"; body: MathNode };

const SYMBOLS: Readonly<Record<string, string>> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", zeta: "ζ",
  eta: "η", theta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ",
  nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ",
  upsilon: "υ", phi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", leq: "≤", le: "≤",
  geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈", equiv: "≡",
  infty: "∞", partial: "∂", nabla: "∇", sum: "∑", prod: "∏", int: "∫",
  to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒",
  Leftarrow: "⇐", leftrightarrow: "↔", mapsto: "↦", in: "∈", notin: "∉",
  subset: "⊂", subseteq: "⊆", cup: "∪", cap: "∩", emptyset: "∅",
  forall: "∀", exists: "∃", neg: "¬", land: "∧", lor: "∨",
  cdotp: "·", ldots: "…", cdots: "⋯", prime: "′", degree: "°",
  langle: "⟨", rangle: "⟩", lfloor: "⌊", rfloor: "⌋", lceil: "⌈",
  rceil: "⌉", vert: "|", Vert: "‖", mid: "∣", sim: "∼", simeq: "≃",
  propto: "∝", perp: "⊥", parallel: "∥", angle: "∠", triangle: "△",
  circ: "∘", ast: "∗", star: "⋆", dagger: "†", bullet: "•",
};

/** Font commands render their argument plainly; the shape is decoration. */
const FONT_COMMANDS: ReadonlySet<string> = new Set([
  "mathrm", "mathbf", "mathit", "mathbb", "mathcal", "mathfrak",
  "text", "textbf", "textit", "operatorname", "boldsymbol", "vec", "hat",
  "bar", "tilde", "dot", "overline", "underline",
]);

const MAX_DEPTH = 12;
const MAX_NODES = 2_000;

interface Cursor {
  source: string;
  at: number;
  nodes: number;
}

function textNode(text: string): MathNode {
  return { kind: "text", text };
}

/** One TeX atom: a group, a command with its arguments, or one character. */
function parseAtom(cursor: Cursor, depth: number): MathNode {
  const { source } = cursor;
  if (cursor.at >= source.length) return textNode("");
  const char = source[cursor.at] ?? "";
  if (char === "{") {
    cursor.at++;
    const inner = parseRow(cursor, depth + 1, true);
    if (source[cursor.at] === "}") cursor.at++;
    return inner;
  }
  if (char === "\\") {
    const match = /^\\([a-zA-Z]+|.)/.exec(source.slice(cursor.at));
    const name = match?.[1] ?? "";
    cursor.at += 1 + name.length;
    if (name === "frac" || name === "dfrac" || name === "tfrac") {
      const top = parseAtom(cursor, depth + 1);
      const bottom = parseAtom(cursor, depth + 1);
      return { kind: "frac", top, bottom };
    }
    if (name === "sqrt") {
      // An optional [n] root index is shown as a leading superscript.
      let index: MathNode | null = null;
      if (source[cursor.at] === "[") {
        const close = source.indexOf("]", cursor.at);
        if (close !== -1) {
          index = parseMath(source.slice(cursor.at + 1, close));
          cursor.at = close + 1;
        }
      }
      const body = parseAtom(cursor, depth + 1);
      const root: MathNode = { kind: "sqrt", body };
      return index === null ? root : { kind: "sup", base: root, script: index };
    }
    if (FONT_COMMANDS.has(name)) return parseAtom(cursor, depth + 1);
    if (name === "left" || name === "right" || name === "big" || name === "Big") {
      return parseAtom(cursor, depth + 1);
    }
    const symbol = SYMBOLS[name];
    if (symbol !== undefined) return textNode(symbol);
    if (name === "," || name === ";" || name === ":" || name === " ") return textNode(" ");
    if (name === "!" ) return textNode("");
    // Unknown command: keep the source visible rather than guessing.
    return textNode(`\\${name}`);
  }
  cursor.at++;
  return textNode(char === "~" ? " " : char);
}

function parseRow(cursor: Cursor, depth: number, inGroup: boolean): MathNode {
  const children: MathNode[] = [];
  while (cursor.at < cursor.source.length && cursor.nodes < MAX_NODES) {
    const char = cursor.source[cursor.at] ?? "";
    if (inGroup && char === "}") break;
    if (char === " " || char === "\n" || char === "\t") {
      cursor.at++;
      continue;
    }
    if (depth > MAX_DEPTH) {
      // Pathological nesting: show the rest literally instead of recursing.
      children.push(textNode(cursor.source.slice(cursor.at)));
      cursor.at = cursor.source.length;
      break;
    }
    let node = parseAtom(cursor, depth);
    cursor.nodes++;
    // Scripts bind to the atom before them; both may appear (x_i^2).
    for (let guard = 0; guard < 2; guard++) {
      const mark = cursor.source[cursor.at];
      if (mark !== "^" && mark !== "_") break;
      cursor.at++;
      const script = parseAtom(cursor, depth + 1);
      node =
        mark === "^"
          ? { kind: "sup", base: node, script }
          : { kind: "sub", base: node, script };
    }
    children.push(node);
  }
  return children.length === 1 ? (children[0] ?? textNode("")) : { kind: "row", children };
}

/** Parse one TeX expression (delimiters already stripped) into a node tree. */
export function parseMath(source: string): MathNode {
  const cursor: Cursor = { source: source.trim(), at: 0, nodes: 0 };
  return parseRow(cursor, 0, false);
}

/** The plain-text reading of a node tree, for aria labels and tests. */
export function mathText(node: MathNode): string {
  switch (node.kind) {
    case "text":
      return node.text;
    case "row":
      return node.children.map(mathText).join("");
    case "sup":
      return `${mathText(node.base)}^${mathText(node.script)}`;
    case "sub":
      return `${mathText(node.base)}_${mathText(node.script)}`;
    case "frac":
      return `(${mathText(node.top)})/(${mathText(node.bottom)})`;
    case "sqrt":
      return `√(${mathText(node.body)})`;
  }
}
