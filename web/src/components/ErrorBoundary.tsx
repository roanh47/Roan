import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { copyText } from "../clipboard.js";

/**
 * The last screen: a render crash used to blank the whole app, which on a
 * phone reads as "Roan is gone" even though the daemon and the chain are
 * fine. The boundary catches the throw, says what happened in plain words,
 * and offers the two ways out that actually work — try rendering again
 * (a transient bad frame) or reload the app (everything else) — plus a
 * diagnostics copy for a bug report. The chain is never touched here:
 * nothing a screen does can lose a conversation.
 */

interface Props {
  children: ReactNode;
  /** Injectable for tests; the app reloads the page. */
  onReload?: () => void;
}

interface State {
  error: Error | null;
  componentStack: string | null;
  copied: boolean | null;
}

/**
 * What "Copy diagnostics" puts on the clipboard. The path only, never the
 * query string: a pairing code rides in `?pair=` and must not end up in a
 * pasted bug report. Stacks are clipped so the paste stays readable.
 */
export function crashDiagnostics(
  error: Error,
  componentStack: string | null,
  at: Date = new Date(),
): string {
  const clip = (text: string): string =>
    text.length <= 2000 ? text : `${text.slice(0, 2000)}…`;
  const lines = [
    "Roan render crash",
    `at: ${at.toISOString()}`,
    `error: ${error.name}: ${error.message}`,
  ];
  if (error.stack !== undefined && error.stack.length > 0) {
    lines.push("stack:", clip(error.stack));
  }
  if (componentStack !== null && componentStack.trim().length > 0) {
    lines.push("components:", clip(componentStack.trim()));
  }
  if (typeof navigator !== "undefined") lines.push(`userAgent: ${navigator.userAgent}`);
  if (typeof window !== "undefined") lines.push(`path: ${window.location.pathname}`);
  return lines.join("\n");
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null, copied: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, copied: null };
  }

  componentDidCatch(_error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? null });
  }

  render(): ReactNode {
    const { error, componentStack, copied } = this.state;
    if (error === null) return this.props.children;
    const reload = this.props.onReload ?? ((): void => window.location.reload());
    return (
      <div className="crash" role="alert">
        <div className="crash__card">
          <h1 className="crash__title">Roan hit a snag drawing this screen</h1>
          <p className="crash__body">
            Your conversations are safe — they live in the chain, not in this
            window. Reloading the app almost always brings the screen back.
          </p>
          <p className="crash__error">{error.message}</p>
          <div className="crash__actions">
            <button type="button" className="button button--primary" onClick={reload}>
              Reload Roan
            </button>
            <button
              type="button"
              className="button"
              onClick={() => this.setState({ error: null, componentStack: null, copied: null })}
            >
              Try again
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                void copyText(crashDiagnostics(error, componentStack)).then((ok) =>
                  this.setState({ copied: ok }),
                );
              }}
            >
              Copy diagnostics
            </button>
          </div>
          {copied !== null ? (
            <p className="crash__body" role="status">
              {copied
                ? "Diagnostics copied — paste them into a bug report."
                : "Copying did not work here; the details below can be selected by hand."}
            </p>
          ) : null}
          <details className="crash__details">
            <summary>Technical details</summary>
            <pre className="onboarding__code onboarding__log">
              {crashDiagnostics(error, componentStack)}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}

