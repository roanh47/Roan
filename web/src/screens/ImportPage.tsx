import { useState } from "react";
import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { ImportPanel, type ImportCandidate, type ImportPlanView } from "../panels/ImportPanel.js";

/** Bring instruction files from other agents into this home. */
export function ImportPage({ client }: { client: ChainClient }): ReactElement {
  const [folders, setFolders] = useState("");
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [plan, setPlan] = useState<ImportPlanView | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const paths = folders
    .split(/[,\s]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const scan = (): void => {
    if (paths.length === 0) {
      setStatus("Name at least one folder to look in (for example ~/code).");
      return;
    }
    setBusy(true);
    setStatus(null);
    client
      .request<{ ok?: boolean; files?: ImportCandidate[]; error?: string }>("import_discover", { candidates: paths })
      .then((reply) => {
        if (reply.ok === false) {
          setStatus(reply.error ?? "discovery failed");
          return;
        }
        setCandidates(reply.files ?? []);
        return client.request<{ ok?: boolean; plan?: ImportPlanView; error?: string }>("import_plan", {
          candidates: paths,
        });
      })
      .then((reply) => {
        if (reply === undefined) return;
        if (reply.ok === false) {
          setStatus(reply.error ?? "planning failed");
          return;
        }
        setPlan(reply.plan ?? null);
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "import failed"))
      .finally(() => setBusy(false));
  };

  const apply = (): void => {
    setBusy(true);
    setStatus(null);
    client
      .request<{ ok?: boolean; written?: string[]; conflicts?: { path: string }[]; error?: string }>("import_apply", {
        candidates: paths,
        confirm: true,
      })
      .then((reply) => {
        if (reply.ok === false) {
          setStatus(reply.error ?? "import failed");
          return;
        }
        const written = reply.written?.length ?? 0;
        const conflictCount = reply.conflicts?.length ?? 0;
        setStatus(`Imported ${String(written)} file(s); ${String(conflictCount)} left alone.`);
        return client
          .request<{ ok?: boolean; plan?: ImportPlanView }>("import_plan", { candidates: paths })
          .then((next) => setPlan(next.plan ?? null));
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "import failed"))
      .finally(() => setBusy(false));
  };

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Import</h2>
      </header>
      <p className="panel__sub">
        Look for instruction files other agents left behind (AGENTS.md, CLAUDE.md, …) and copy them into
        this home under <code>imported/</code>. Nothing that already exists is overwritten.
      </p>
      <label className="onboarding__label" htmlFor="import-folders">
        Folders to look in
      </label>
      <input
        id="import-folders"
        className="onboarding__input"
        value={folders}
        placeholder="~/code, ~/projects"
        onChange={(event) => setFolders(event.target.value)}
        spellCheck={false}
      />
      <button type="button" className="panel__secondary" onClick={scan} disabled={busy}>
        Scan
      </button>
      {status !== null ? <p className="panel__sub">{status}</p> : null}
      {plan !== null ? (
        <ImportPanel
          candidates={candidates}
          plan={plan}
          status={status}
          onImport={apply}
        />
      ) : null}
    </section>
  );
}
