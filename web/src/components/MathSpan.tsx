import type { ReactElement } from "react";
import { mathText, parseMath, type MathNode } from "../math.js";

/**
 * Math rendering for chat answers (ledger C09): a hand-rolled TeX subset
 * becomes styled text nodes, never markup.
 */


function MathTree({ node }: { node: MathNode }): ReactElement {
  switch (node.kind) {
    case "text":
      return <span>{node.text}</span>;
    case "row":
      return (
        <>
          {node.children.map((child, index) => (
            <MathTree node={child} key={index} />
          ))}
        </>
      );
    case "sup":
      return (
        <span>
          <MathTree node={node.base} />
          <sup>
            <MathTree node={node.script} />
          </sup>
        </span>
      );
    case "sub":
      return (
        <span>
          <MathTree node={node.base} />
          <sub>
            <MathTree node={node.script} />
          </sub>
        </span>
      );
    case "frac":
      return (
        <span className="md__frac">
          <span className="md__frac-top">
            <MathTree node={node.top} />
          </span>
          <span className="md__frac-bottom">
            <MathTree node={node.bottom} />
          </span>
        </span>
      );
    case "sqrt":
      return (
        <span className="md__sqrt">
          √<span className="md__sqrt-body">
            <MathTree node={node.body} />
          </span>
        </span>
      );
  }
}

export function MathSpan({ source, display }: { source: string; display?: boolean }): ReactElement {
  const tree = parseMath(source);
  const label = mathText(tree);
  if (display === true) {
    return (
      <div className="md__math md__math--display" role="math" aria-label={label} title={source}>
        <MathTree node={tree} />
      </div>
    );
  }
  return (
    <span className="md__math" role="math" aria-label={label} title={source}>
      <MathTree node={tree} />
    </span>
  );
}
