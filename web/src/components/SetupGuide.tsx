import type { ReactElement } from "react";
import { setupSteps, type SetupFacts } from "../onboarding.js";

export interface SetupGuideProps {
  facts: SetupFacts;
  onSetupModel: () => void;
  onInviteDevice: () => void;
  onDismiss: () => void;
}

/**
 * The first-run checklist above an empty conversation: model, second
 * device, first message. It is a view of synced state, not a wizard —
 * finishing a step on the phone ticks it here, and dismissing it
 * anywhere dismisses it everywhere.
 */
export function SetupGuide({
  facts,
  onSetupModel,
  onInviteDevice,
  onDismiss,
}: SetupGuideProps): ReactElement {
  const steps = setupSteps(facts);
  return (
    <section className="setupguide" aria-label="Set up Roan">
      <header className="setupguide__head">
        <h2 className="setupguide__title">Set up Roan</h2>
        <button type="button" className="setupguide__dismiss" onClick={onDismiss}>
          Dismiss
        </button>
      </header>
      <p className="setupguide__sub">
        A laptop and a phone are enough — no server, no account. Each device runs Roan itself and
        they keep each other equal.
      </p>
      <ol className="setupguide__steps">
        {steps.map((step) => (
          <li
            key={step.id}
            className={step.done ? "setupguide__step setupguide__step--done" : "setupguide__step"}
          >
            <span className="setupguide__mark" aria-hidden="true">
              {step.done ? "✓" : "○"}
            </span>
            <span className="setupguide__body">
              <span className="setupguide__steptitle">
                {step.title}
                {step.optional && !step.done ? (
                  <span className="setupguide__optional"> optional</span>
                ) : null}
                {step.done ? <span className="sr-only"> (done)</span> : null}
              </span>
              {!step.done ? <span className="setupguide__detail">{step.detail}</span> : null}
              {step.id === "model" && !step.done ? (
                <button type="button" className="setupguide__action" onClick={onSetupModel}>
                  Choose a model
                </button>
              ) : null}
              {step.id === "device" && !step.done ? (
                <button type="button" className="setupguide__action" onClick={onInviteDevice}>
                  Invite a device
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
