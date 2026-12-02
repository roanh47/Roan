import type { ReactElement } from "react";

/** The answer to a `/btw` question: beside the chat, never inside it. */
export function SideCard({
  question,
  answer,
  done,
  onClose,
}: {
  question: string;
  answer: string;
  done: boolean;
  onClose: () => void;
}): ReactElement {
  return (
    <section className="panel ask" aria-label="A side question">
      <p className="ask__question">
        <strong>Aside:</strong> {question}
      </p>
      <p className="panel__sub">
        {answer.length > 0 ? answer : done ? "(no answer)" : "Thinking beside the conversation…"}
      </p>
      <div className="ask__options">
        <button type="button" className="panel__secondary" onClick={onClose}>
          Dismiss
        </button>
      </div>
    </section>
  );
}
