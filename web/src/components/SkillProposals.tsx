import { useState, type ReactElement } from "react";
import { diffSkillText } from "../../../src/skills/diff.js";
import type { SkillProposal } from "../../../src/skills/fold.js";

/**
 * Skills the agent wants to keep, waiting for the owner.
 *
 * The agent can only propose. This is where a person reads what it wrote —
 * with where it came from — edits it if it is nearly right, and says yes
 * or no. Approving over an existing skill of the same name is a conflict,
 * never a silent overwrite: the daemon refuses, this card shows the diff,
 * and only an explicit "replace" sends it again. With nothing waiting the
 * component renders nothing.
 */
export interface SkillDraftEdit {
  name: string;
  description: string;
  body: string;
}

export interface SkillAnswer {
  ok?: boolean;
  error?: string;
  conflict?: SkillDraftEdit | null;
}

export interface SkillProposalRow extends SkillProposal {
  /** The installed skill this would replace, when the daemon named one. */
  conflict?: SkillDraftEdit | null;
}

export interface SkillProposalsProps {
  proposals: readonly SkillProposalRow[];
  onAnswer: (
    id: string,
    approve: boolean,
    options?: { edited?: SkillDraftEdit; replace?: boolean },
  ) => Promise<SkillAnswer | void>;
}

function provenance(proposal: SkillProposalRow): string {
  const parts = ["proposed by Roan, not saved yet"];
  if (proposal.source !== undefined) parts.push(`from chat ${proposal.source.slice(0, 8)}`);
  if (proposal.ts !== undefined) parts.push(new Date(proposal.ts).toLocaleDateString());
  return parts.join(" · ");
}

function ProposalCard({
  proposal,
  onAnswer,
}: {
  proposal: SkillProposalRow;
  onAnswer: SkillProposalsProps["onAnswer"];
}): ReactElement {
  const [editing, setEditing] = useState<SkillDraftEdit | null>(null);
  const [conflict, setConflict] = useState<SkillDraftEdit | null>(proposal.conflict ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const draft: SkillDraftEdit = editing ?? {
    name: proposal.name,
    description: proposal.description,
    body: proposal.body,
  };
  const ready =
    draft.name.trim().length > 0 && draft.description.trim().length > 0 && draft.body.trim().length > 0;

  async function answer(approve: boolean, replace = false): Promise<void> {
    setBusy(true);
    try {
      const result = await onAnswer(proposal.id, approve, {
        ...(approve && editing !== null ? { edited: draft } : {}),
        ...(replace ? { replace: true } : {}),
      });
      if (result !== undefined && result.ok !== true) {
        if (result.conflict !== undefined && result.conflict !== null) setConflict(result.conflict);
        setError(result.error ?? "could not answer the skill proposal");
      } else {
        setError(null);
      }
    } catch {
      setError("could not answer the skill proposal");
    } finally {
      setBusy(false);
    }
  }

  const diff = conflict === null ? null : diffSkillText(conflict.body, draft.body);

  return (
    <div className="approval" data-resolved="open">
      <div style={{ flex: 1, minWidth: 0 }}>
        <details>
          <summary style={{ cursor: "pointer" }}>
            Roan wants to save a skill: <strong>{proposal.name}</strong> — {proposal.description}
          </summary>
          <p className="panel__sub">{provenance(proposal)}</p>
          {editing === null ? (
            <pre
              style={{
                whiteSpace: "pre-wrap",
                margin: "8px 0 0",
                fontSize: "calc(12.5px * var(--font-scale))",
                lineHeight: 1.45,
              }}
            >
              {proposal.body}
            </pre>
          ) : null}
        </details>
        {editing !== null ? (
          <div className="panel__form">
            <input
              className="panel__input"
              aria-label="Skill name"
              value={editing.name}
              spellCheck={false}
              onChange={(event) => setEditing({ ...editing, name: event.target.value })}
            />
            <input
              className="panel__input"
              aria-label="When to use it"
              value={editing.description}
              onChange={(event) => setEditing({ ...editing, description: event.target.value })}
            />
            <textarea
              className="panel__input panel__textarea"
              aria-label="Instructions"
              value={editing.body}
              onChange={(event) => setEditing({ ...editing, body: event.target.value })}
            />
          </div>
        ) : null}
        {conflict !== null ? (
          <div>
            <p className="panel__status" role="status">
              A skill named “{conflict.name}” already exists. Approving replaces it
              {diff !== null && !diff.tooLarge
                ? ` (${String(diff.added)} lines added, ${String(diff.removed)} removed)`
                : ""}
              .
            </p>
            {diff !== null && !diff.tooLarge ? (
              <pre
                aria-label={`Changes to ${conflict.name}`}
                style={{ whiteSpace: "pre-wrap", margin: "8px 0" }}
              >
                {diff.lines
                  .map(
                    (line) =>
                      `${line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "} ${line.text}`,
                  )
                  .join("\n")}
              </pre>
            ) : (
              <p className="panel__sub">Too large to diff here; open the existing skill to compare.</p>
            )}
          </div>
        ) : null}
        {error !== null && conflict === null ? (
          <p className="panel__status" role="status">
            {error}
          </p>
        ) : null}
        <span className="approval__buttons">
          {conflict !== null ? (
            <button type="button" disabled={busy || !ready} onClick={() => void answer(true, true)}>
              Replace existing skill
            </button>
          ) : (
            <button type="button" disabled={busy || !ready} onClick={() => void answer(true)}>
              {editing === null ? "Save skill" : "Save edited skill"}
            </button>
          )}
          {editing === null ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setEditing({
                  name: proposal.name,
                  description: proposal.description,
                  body: proposal.body,
                })
              }
            >
              Edit first
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={() => setEditing(null)}>
              Cancel edit
            </button>
          )}
          <button
            type="button"
            className="approval__deny"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            Dismiss
          </button>
        </span>
      </div>
    </div>
  );
}

export function SkillProposals({ proposals, onAnswer }: SkillProposalsProps): ReactElement | null {
  if (proposals.length === 0) return null;
  return (
    <div className="skillproposals" role="region" aria-label="Skills Roan proposes">
      {proposals.map((proposal) => (
        <ProposalCard key={proposal.id} proposal={proposal} onAnswer={onAnswer} />
      ))}
    </div>
  );
}

export default SkillProposals;
