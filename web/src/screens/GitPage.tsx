import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { GitPanel, type GitChangedFile } from "../panels/GitPanel.js";

/** The workspace repository: changed files and a commit box, straight from git. */
interface GitStatusReply {
  ok?: boolean;
  error?: string;
  branch?: string;
  workspace?: string;
  entries?: readonly { status: string; path: string }[];
  diff?: string;
  diffError?: string;
}

function toChangedFiles(entries: GitStatusReply["entries"]): GitChangedFile[] {
  return (entries ?? []).map((entry) => {
    const index = entry.status.charAt(0);
    const worktree = entry.status.charAt(1);
    const untracked = index === "?" && worktree === "?";
    return {
      path: entry.path,
      code: entry.status.trim(),
      staged: !untracked && index !== " " && index !== "",
      unstaged: !untracked && worktree !== " " && worktree !== "",
      untracked,
    };
  });
}

export function GitPage({ client }: { client: Pick<ChainClient, "request"> }): ReactElement {
  const [branch, setBranch] = useState<string>("");
  const [workspace, setWorkspace] = useState<string>("");
  const [files, setFiles] = useState<GitChangedFile[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState("");
  const [diffError, setDiffError] = useState<string | null>(null);

  const load = (): void => {
    client
      .request<GitStatusReply>("git_status")
      .then((reply) => {
        if (reply.ok === false) {
          setError(reply.error ?? "git did not answer");
          return;
        }
        setError(null);
        setBranch(reply.branch ?? "");
        setWorkspace(reply.workspace ?? "");
        setFiles(toChangedFiles(reply.entries));
        setDiff(reply.diff ?? "");
        setDiffError(reply.diffError ?? null);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "git did not answer"));
  };

  useEffect(() => {
    load();
  }, []);

  const commit = (message: string): void => {
    setBusy(true);
    setStatus(null);
    client
      .request<{ ok?: boolean; error?: string; output?: string }>("git_commit", { message })
      .then((reply) => {
        setStatus(reply.ok === true ? (reply.output ?? "committed") : (reply.error ?? "commit failed"));
        setDraft("");
        load();
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "commit failed"))
      .finally(() => setBusy(false));
  };

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Git</h2>
      </header>
      <p className="panel__sub">
        {error !== null
          ? error
          : workspace.length > 0
            ? `Repository: ${workspace}${branch.length > 0 ? ` on ${branch}` : ""}`
            : "Reading the workspace repository…"}
      </p>
      {error === null ? (
        <GitPanel files={files} onCommit={commit} status={status} draft={draft} busy={busy} diff={diff} diffError={diffError} />
      ) : null}
      <button type="button" className="panel__secondary" onClick={load} disabled={busy}>
        Refresh
      </button>
    </section>
  );
}
