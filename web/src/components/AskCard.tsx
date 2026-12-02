import { useState } from "react";
import type { ReactElement } from "react";

/**
 * A question from the agent, answered in the app. It sits where the composer
 * would be, so the turn waits on a real screen instead of guessing.
 */
export function AskCard({
  question,
  options,
  onAnswer,
}: {
  question: string;
  options: readonly string[];
  onAnswer: (answer: string) => void;
}): ReactElement {
  const [answer, setAnswer] = useState("");
  return (
    <section className="panel ask" aria-label="A question from Roan">
      <p className="ask__question">{question}</p>
      {options.length > 0 ? (
        <div className="ask__options">
          {options.map((option) => (
            <button key={option} type="button" className="panel__secondary" onClick={() => onAnswer(option)}>
              {option}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="ask__form"
        onSubmit={(event) => {
          event.preventDefault();
          onAnswer(answer.trim());
        }}
      >
        <input
          className="onboarding__input"
          value={answer}
          aria-label="Your answer"
          placeholder="Type an answer"
          onChange={(event) => setAnswer(event.target.value)}
          spellCheck={false}
        />
        <button type="submit" className="panel__secondary">
          Answer
        </button>
        <button type="button" className="panel__secondary" onClick={() => onAnswer("")}>
          Skip
        </button>
      </form>
    </section>
  );
}
