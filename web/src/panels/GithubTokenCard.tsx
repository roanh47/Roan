import { useCallback, useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/**
 * The built-in GitHub tools token, as its own card in Connections.
 *
 * This is not the GitHub MCP connection: Roan's own read-only
 * `github_issues`/`github_file` tools use this token, the MCP connection
 * has a separate sign-in, and the card says so. The token syncs to every
 * device like every sign-in; the app only ever learns whether one is set.
 */
interface GithubAnswer {
  ok?: boolean;
  error?: string;
  github?: { signedIn: boolean; problem: string | null };
}

export function GithubTokenCard({ client }: { client: ChainClient }): ReactElement {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const take = useCallback((answer: GithubAnswer, done: string | null): void => {
    if (answer.ok === true && answer.github !== undefined) {
      setSignedIn(answer.github.signedIn);
      setProblem(answer.github.problem);
      setStatus(done);
    } else {
      setStatus(answer.error ?? "that did not work");
    }
  }, []);

  useEffect(() => {
    void client
      .request<GithubAnswer>("github_token_status")
      .then((answer) => take(answer, null))
      .catch(() => setStatus("could not read the GitHub tools token status"));
  }, [client, take]);

  function save(): void {
    const clean = token.trim();
    if (clean.length === 0) return;
    setBusy(true);
    void client
      .request<GithubAnswer>("github_token_set", { token: clean })
      .then((answer) => {
        take(answer, "GitHub tools token saved — it syncs to every device");
        if (answer.ok === true) setToken("");
      })
      .catch(() => setStatus("could not save the token"))
      .finally(() => setBusy(false));
  }

  function remove(): void {
    setBusy(true);
    void client
      .request<GithubAnswer>("github_token_remove")
      .then((answer) => take(answer, "GitHub tools token removed from every device"))
      .catch(() => setStatus("could not remove the token"))
      .finally(() => setBusy(false));
  }

  return (
    <div className="panel__form">
      <span className="panel__path">GitHub tools (built-in)</span>
      <span className="panel__sub">
        Roan's own read-only GitHub tools — listing issues and reading files — use this token. It is
        separate from a GitHub MCP connection above, which has its own sign-in.
        {signedIn === null
          ? " Loading…"
          : signedIn
            ? " A token is set and synced to every device."
            : " No token is set yet."}
      </span>
      {problem !== null ? <span className="panel__status" role="status">{problem}</span> : null}
      {status !== null ? (
        <span className="panel__status" role="status">
          {status}
        </span>
      ) : null}
      <input
        className="panel__input"
        type="password"
        aria-label="GitHub tools token"
        placeholder={signedIn ? "Paste a new token to replace the saved one" : "Paste a GitHub personal access token"}
        value={token}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setToken(event.target.value)}
      />
      <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="panel__primary"
          disabled={busy || token.trim().length === 0}
          onClick={save}
        >
          Save GitHub tools token
        </button>
        {signedIn ? (
          <button type="button" className="panel__secondary" disabled={busy} onClick={remove}>
            Remove token
          </button>
        ) : null}
      </span>
    </div>
  );
}

export default GithubTokenCard;
