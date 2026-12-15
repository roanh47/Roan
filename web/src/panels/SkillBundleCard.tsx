import { useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/**
 * Export and import skills as one portable file. Import is checked
 * before anything is written: the daemon returns a plan naming
 * collisions and any scripts or hooks, and the owner accepts that plan
 * explicitly. Imported scripts are never made executable and a bundled
 * hooks.json never becomes the real one.
 */
interface ImportPlan {
  skills: { name: string; description: string; files: string[] }[];
  collisions: string[];
  flagged: { skill: string; path: string; reason: string }[];
}

interface BundleAnswer {
  ok?: boolean;
  error?: string;
  filename?: string;
  bundle?: string;
  skipped?: string[];
  imported?: string[];
  plan?: ImportPlan;
}

export function SkillBundleCard({
  client,
  skillNames,
  onChanged,
}: {
  client: ChainClient;
  skillNames: readonly string[];
  onChanged: () => void;
}): ReactElement {
  const [exported, setExported] = useState<{ filename: string; bundle: string; skipped: string[] } | null>(null);
  const [importText, setImportText] = useState("");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [allowFlagged, setAllowFlagged] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  function runExport(names?: string[]): void {
    void client
      .request<BundleAnswer>("skill_export", names === undefined ? {} : { names })
      .then((answer) => {
        if (answer.ok === true && answer.bundle !== undefined) {
          setExported({
            filename: answer.filename ?? "roan-skills.json",
            bundle: answer.bundle,
            skipped: answer.skipped ?? [],
          });
          setStatus(null);
        } else setStatus(answer.error ?? "could not export the skills");
      })
      .catch(() => setStatus("could not export the skills"));
  }

  function runImport(dryRun: boolean, replace = false): void {
    void client
      .request<BundleAnswer>("skill_import", {
        text: importText,
        ...(dryRun ? { dryRun: true } : { replace, allowFlagged }),
      })
      .then((answer) => {
        if (answer.plan !== undefined) setPlan(answer.plan);
        if (answer.ok !== true) {
          setStatus(answer.error ?? "that import was refused");
          return;
        }
        if (dryRun) {
          setStatus("Checked. Nothing is imported yet.");
          return;
        }
        const imported = answer.imported ?? [];
        const skipped = answer.skipped ?? [];
        setStatus(
          `Imported ${imported.length === 0 ? "nothing" : imported.join(", ")}` +
            (skipped.length > 0 ? `; skipped existing ${skipped.join(", ")}` : ""),
        );
        setPlan(null);
        setImportText("");
        setAllowFlagged(false);
        onChanged();
      })
      .catch(() => setStatus("that import was refused"));
  }

  return (
    <div className="panel__form">
      <span className="panel__path">Export and import</span>
      <span className="panel__sub">
        A portable bundle file of skills. Importing checks the file first and names any scripts or hooks
        before anything is written; imported scripts are never made executable.
      </span>
      {status !== null ? (
        <p className="panel__status" role="status">
          {status}
        </p>
      ) : null}
      <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="panel__secondary"
          disabled={skillNames.length === 0}
          onClick={() => runExport()}
        >
          Export all skills
        </button>
        {skillNames.map((name) => (
          <button
            key={name}
            type="button"
            className="panel__secondary"
            aria-label={`Export skill ${name}`}
            onClick={() => runExport([name])}
          >
            Export {name}
          </button>
        ))}
      </span>
      {exported !== null ? (
        <>
          <a
            className="panel__link"
            href={`data:application/json;charset=utf-8,${encodeURIComponent(exported.bundle)}`}
            download={exported.filename}
          >
            Download {exported.filename}
          </a>
          {exported.skipped.length > 0 ? (
            <span className="panel__sub">Left out (not text): {exported.skipped.join(", ")}</span>
          ) : null}
          <textarea
            className="panel__input panel__textarea"
            aria-label="Exported skill bundle"
            readOnly
            value={exported.bundle}
          />
        </>
      ) : null}
      <label className="panel__label" htmlFor="skill-import-file">
        Import a skill bundle or SKILL.md
      </label>
      <input
        id="skill-import-file"
        className="panel__file"
        type="file"
        accept=".json,.md,application/json,text/markdown"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file === undefined) return;
          void file.text().then((text) => {
            setImportText(text);
            setPlan(null);
          });
        }}
      />
      <textarea
        className="panel__input panel__textarea"
        aria-label="Skill bundle to import"
        placeholder="…or paste a skill bundle or SKILL.md here"
        value={importText}
        onChange={(event) => {
          setImportText(event.target.value);
          setPlan(null);
        }}
      />
      <button
        type="button"
        className="panel__secondary"
        disabled={importText.trim().length === 0}
        onClick={() => runImport(true)}
      >
        Check import
      </button>
      {plan !== null ? (
        <div className="panel__form">
          <span className="panel__sub">
            {plan.skills.map((skill) => `${skill.name} — ${skill.description}`).join("; ")}
          </span>
          {plan.collisions.length > 0 ? (
            <span className="panel__sub">
              Already exists: {plan.collisions.join(", ")}. Importing skips those unless you replace them.
            </span>
          ) : null}
          {plan.flagged.length > 0 ? (
            <>
              <span className="panel__sub">
                Carries{" "}
                {plan.flagged.map((file) => `${file.reason} ${file.skill}/${file.path}`).join(", ")}. These
                are stored as plain files, never run or made executable by Roan.
              </span>
              <label className="panel__label">
                <input
                  type="checkbox"
                  checked={allowFlagged}
                  onChange={(event) => setAllowFlagged(event.target.checked)}
                />{" "}
                Import including those scripts and hooks
              </label>
            </>
          ) : null}
          <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="panel__primary"
              disabled={plan.flagged.length > 0 && !allowFlagged}
              onClick={() => runImport(false)}
            >
              Import
            </button>
            {plan.collisions.length > 0 ? (
              <button
                type="button"
                className="panel__secondary"
                disabled={plan.flagged.length > 0 && !allowFlagged}
                onClick={() => runImport(false, true)}
              >
                Import and replace existing
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export default SkillBundleCard;
