import { randomUUID as uuid } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseFrontmatter } from "../context/frontmatter.js";
import type { SkillLibrary, SkillSummary } from "../context/skills.js";
import { parseSkillImport, planSkillImport, renderSkillBundle } from "../skills/bundle.js";
import { exportSkill, installBundleSkill } from "../skills/bundle-files.js";
import {
  SKILL_APPROVAL_KIND,
  SKILL_PROPOSAL_EVENT,
  SKILL_REJECTION_KIND,
  foldSkillProposals,
  proposedSkills,
  type SkillProposal,
} from "../skills/fold.js";
import { MAX_BODY_CHARS, MAX_DESCRIPTION_CHARS, normaliseSkillName, type SkillDraft } from "../skills/parse.js";
import { installSkill } from "../skills/propose-tool.js";
import type { DaemonContext } from "./context.js";

/**
 * The skill proposal and bundle frames. Approving is explicit about the
 * two things that used to be silent: an edit-before-approve lands the
 * edited text (and the approval event carries it, so every device folds
 * the same skill), and approving over an existing skill of the same name
 * is refused as a conflict — with the existing text, for the diff —
 * until the owner confirms the replacement. Import is two-step for the
 * same reason: a dry run returns the plan (collisions, flagged scripts
 * and hooks) and nothing is written until the owner accepts it.
 */

export interface SkillFrameDeps {
  readonly ctx: DaemonContext;
  readonly skills: SkillLibrary;
  readonly clearPrompts: () => void;
  /** Publish the env into the chain; a no-op before a chain exists. */
  readonly publish: () => void;
}

export const SKILL_FRAME_KINDS: ReadonlySet<string> = new Set([
  "skill_proposals",
  "skill_approve",
  "skill_reject",
  "skill_export",
  "skill_import",
]);

async function existingDraft(skill: SkillSummary): Promise<SkillDraft> {
  const raw = await readFile(join(skill.dir, "SKILL.md"), "utf8").catch(() => "");
  return { name: skill.name, description: skill.description, body: parseFrontmatter(raw).body.trim() };
}

async function proposalRows(deps: SkillFrameDeps): Promise<Record<string, unknown>[]> {
  const current = deps.ctx.session;
  if (current === null) return [];
  const events = current.store.read(current.identity.chainId, 1, 100_000);
  const installed = new Map((await deps.skills.list()).map((skill) => [skill.name, skill]));
  const rows: Record<string, unknown>[] = [];
  for (const proposal of proposedSkills(events)) {
    const clash = installed.get(proposal.name);
    rows.push({
      ...proposal,
      conflict: clash === undefined ? null : await existingDraft(clash),
    });
  }
  return rows;
}

function editedDraft(data: Record<string, unknown>, proposal: SkillProposal): SkillDraft | { error: string } {
  const raw = data["edited"];
  if (raw === undefined) {
    return { name: proposal.name, description: proposal.description, body: proposal.body };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { error: "edited must be an object" };
  const record = raw as Record<string, unknown>;
  const name = normaliseSkillName(record["name"] ?? proposal.name);
  const description =
    typeof record["description"] === "string" ? record["description"].replace(/\s+/g, " ").trim() : "";
  const body = typeof record["body"] === "string" ? record["body"].trim() : "";
  if (name === null || description.length === 0 || description.length > MAX_DESCRIPTION_CHARS) {
    return { error: "an edited skill needs a slug name and a one-line description" };
  }
  if (body.length === 0 || body.length > MAX_BODY_CHARS) {
    return { error: `an edited skill needs a body of at most ${String(MAX_BODY_CHARS)} characters` };
  }
  return { name, description, body };
}

async function answerProposal(
  kind: string,
  data: Record<string, unknown>,
  deps: SkillFrameDeps,
): Promise<Record<string, unknown>> {
  const current = deps.ctx.session;
  const id = typeof data["id"] === "string" ? data["id"].trim() : "";
  if (current === null || id.length === 0) return { ok: false, error: "no chain, or no proposal id" };
  const events = current.store.read(current.identity.chainId, 1, 100_000);
  const proposal = foldSkillProposals(events).find((entry) => entry.id === id);
  if (proposal === undefined || proposal.status !== "pending") {
    return { ok: false, error: "that proposal is not waiting for an answer" };
  }
  const approve = kind === "skill_approve";
  let draft: SkillDraft | null = null;
  if (approve) {
    const edited = editedDraft(data, proposal);
    if ("error" in edited) return { ok: false, error: edited.error };
    draft = edited;
    const wanted = draft;
    const clash = (await deps.skills.list()).find((skill) => skill.name === wanted.name);
    const existing = clash === undefined ? null : await existingDraft(clash);
    const differs =
      existing !== null && (existing.body !== wanted.body || existing.description !== wanted.description);
    if (differs && data["replace"] !== true) {
      return {
        ok: false,
        conflict: existing,
        error: `a skill named "${wanted.name}" already exists; approving would replace it`,
      };
    }
    await installSkill(deps.ctx.paths.home, wanted);
  }
  const event = current.store.append(current.identity.chainId, {
    id: uuid(),
    node: current.identity.nodeId,
    type: SKILL_PROPOSAL_EVENT,
    data: approve
      ? {
          kind: SKILL_APPROVAL_KIND,
          id,
          status: "approved",
          // The approved text travels with the approval, edited or not.
          ...(draft === null ? {} : { name: draft.name, description: draft.description, body: draft.body }),
        }
      : { kind: SKILL_REJECTION_KIND, id },
  });
  deps.ctx.control?.broadcast({ t: "append", event });
  if (approve) {
    deps.clearPrompts();
    deps.publish();
  }
  return { ok: true, name: draft?.name ?? proposal.name, saved: approve, proposals: await proposalRows(deps) };
}

async function exportSkills(
  data: Record<string, unknown>,
  deps: SkillFrameDeps,
): Promise<Record<string, unknown>> {
  const wanted = Array.isArray(data["names"])
    ? new Set(data["names"].filter((name): name is string => typeof name === "string"))
    : null;
  const all = await deps.skills.list();
  const chosen = wanted === null ? all : all.filter((skill) => wanted.has(skill.name));
  if (chosen.length === 0) return { ok: false, error: "no such skill to export" };
  const exported = [];
  const skipped: string[] = [];
  for (const skill of chosen) {
    const entry = await exportSkill(skill);
    exported.push(entry.skill);
    for (const file of entry.skipped) skipped.push(`${skill.name}/${file}`);
  }
  const single = exported.length === 1 ? exported[0] : undefined;
  return {
    ok: true,
    filename: single === undefined ? "roan-skills.json" : `${single.name}.roan-skill.json`,
    bundle: renderSkillBundle(exported, new Date().toISOString()),
    skills: exported.map((skill) => skill.name),
    skipped,
  };
}

async function importSkills(
  data: Record<string, unknown>,
  deps: SkillFrameDeps,
): Promise<Record<string, unknown>> {
  const text = typeof data["text"] === "string" ? data["text"] : "";
  let skills;
  try {
    skills = parseSkillImport(text);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "that import is not valid" };
  }
  const existing = new Set((await deps.skills.list()).map((skill) => skill.name));
  const plan = planSkillImport(skills, existing);
  const summary = {
    skills: plan.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      files: skill.files.map((file) => file.path),
    })),
    collisions: plan.collisions,
    flagged: plan.flagged,
  };
  if (data["dryRun"] === true) return { ok: true, dryRun: true, plan: summary };
  if (plan.flagged.length > 0 && data["allowFlagged"] !== true) {
    return {
      ok: false,
      plan: summary,
      error: "this import carries scripts or hooks; accept them explicitly before importing",
    };
  }
  const replace = data["replace"] === true;
  const imported: string[] = [];
  const skipped: string[] = [];
  for (const skill of plan.skills) {
    if (existing.has(skill.name) && !replace) {
      skipped.push(skill.name);
      continue;
    }
    await installBundleSkill(deps.ctx.paths.home, skill, replace);
    imported.push(skill.name);
  }
  if (imported.length > 0) {
    deps.clearPrompts();
    deps.publish();
  }
  return { ok: true, imported, skipped, plan: summary };
}

export async function handleSkillFrame(
  kind: string,
  data: Record<string, unknown>,
  deps: SkillFrameDeps,
): Promise<Record<string, unknown> | null> {
  if (!SKILL_FRAME_KINDS.has(kind)) return null;
  if (kind === "skill_proposals") return { ok: true, proposals: await proposalRows(deps) };
  if (kind === "skill_export") return exportSkills(data, deps);
  if (kind === "skill_import") return importSkills(data, deps);
  return answerProposal(kind, data, deps);
}
