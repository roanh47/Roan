import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { EffortPicker, EFFORT_LABEL, isEffort, type Effort } from "../components/EffortPicker.js";
import { ModelPickField, type ModelPick, type PickAccount } from "../components/ModelPickField.js";

/**
 * Which model does which job.
 *
 * The model in the header answers the conversation. This page holds the rest:
 * how hard it thinks, what a turn retries on when a request fails, the model
 * pinned to each turn role (planner, executor, side), and the helper models
 * — one that looks at images, one for background work, one for Mini Roans.
 * An empty pin or helper means the main model does that job. Every slot is
 * the same ModelPickField, so picking works the same everywhere.
 */

const HELPERS: readonly { slot: string; label: string; hint: string }[] = [
  { slot: "vision", label: "Vision", hint: "Looks at a photo you attach and describes it, for a main model that cannot see images." },
  { slot: "background", label: "Background", hint: "Work you never read live, such as picking what to remember from a chat. A small model is enough." },
  { slot: "mini", label: "Mini Roan", hint: "The model a Mini Roan runs on when Roan hands off a task." },
];

const ROLES: readonly { role: string; label: string; hint: string }[] = [
  { role: "planner", label: "Planner", hint: "Answers turns in plan mode. Empty means the conversation's model plans too." },
  { role: "executor", label: "Executor", hint: "Answers ordinary turns. A model picked for one conversation still wins there." },
  { role: "side", label: "Side", hint: "Answers side questions. Empty means the background model, else the main model." },
];

function readPick(value: unknown): ModelPick {
  if (typeof value !== "object" || value === null) return { provider: "", model: "" };
  const record = value as Record<string, unknown>;
  return {
    provider: typeof record["provider"] === "string" ? record["provider"] : "",
    model: typeof record["model"] === "string" ? record["model"] : "",
  };
}

export function ModelRolesPanel({ client }: { client: ChainClient }): ReactElement {
  const [effort, setEffort] = useState<Effort | null>(null);
  const [fallback, setFallback] = useState<ModelPick>({ provider: "", model: "" });
  const [helpers, setHelpers] = useState<Record<string, ModelPick>>({});
  const [pins, setPins] = useState<Record<string, string>>({});
  const [accounts, setAccounts] = useState<PickAccount[]>([]);
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [effortAnswer, fallbackAnswer, helperAnswer, providerAnswer, roleAnswer] =
        await Promise.all([
          client.request<{ effort?: string }>("effort"),
          client.request<{ model?: string; provider?: string }>("fallback_model"),
          client.request<{ auxiliary?: Record<string, unknown> }>("auxiliary"),
          client.request<{ accounts?: PickAccount[]; active?: string | null }>("providers_list"),
          client.request<{ roleModels?: Record<string, unknown> }>("role_models"),
        ]);
      if (!alive) return;
      if (isEffort(effortAnswer.effort)) setEffort(effortAnswer.effort);
      setFallback({ provider: fallbackAnswer.provider ?? "", model: fallbackAnswer.model ?? "" });
      const loaded: Record<string, ModelPick> = {};
      for (const { slot } of HELPERS) loaded[slot] = readPick(helperAnswer.auxiliary?.[slot]);
      setHelpers(loaded);
      const loadedPins: Record<string, string> = {};
      for (const { role } of ROLES) {
        const pin = roleAnswer.roleModels?.[role];
        loadedPins[role] = typeof pin === "string" ? pin : "";
      }
      setPins(loadedPins);
      setAccounts(providerAnswer.accounts ?? []);
      setActiveProvider(providerAnswer.active ?? null);
    })().catch(() => {
      if (alive) setStatus("could not load the model settings");
    });
    return () => {
      alive = false;
    };
  }, [client]);

  function report(answer: { ok?: boolean; error?: string }, done: string): void {
    setStatus(answer.ok === true ? done : (answer.error ?? "that did not save"));
  }

  function pickEffort(level: Effort): void {
    setEffort(level);
    void client
      .request<{ ok?: boolean; error?: string }>("effort", { effort: level })
      .then((answer) => report(answer, `thinking effort: ${EFFORT_LABEL[level].toLowerCase()}`))
      .catch(() => setStatus("that did not save"));
  }

  function saveFallback(pick: ModelPick): void {
    void client
      .request<{ ok?: boolean; error?: string; model?: string; provider?: string }>("fallback_model", { ...pick })
      .then((answer) => {
        if (answer.ok === true) setFallback({ provider: answer.provider ?? "", model: answer.model ?? "" });
        report(answer, pick.model.trim().length > 0 ? "fallback model saved" : "fallback model cleared");
      })
      .catch(() => setStatus("that did not save"));
  }

  function saveHelper(slot: string, label: string, pick: ModelPick): void {
    void client
      .request<{ ok?: boolean; error?: string }>("auxiliary", { slot, ...pick })
      .then((answer) => {
        if (answer.ok === true) setHelpers((current) => ({ ...current, [slot]: pick }));
        report(answer, pick.model.trim().length > 0 ? `${label} model saved` : `${label} model cleared`);
      })
      .catch(() => setStatus("that did not save"));
  }

  function savePin(role: string, label: string, pick: ModelPick): void {
    void client
      .request<{ ok?: boolean; error?: string; roleModels?: Record<string, unknown> }>("role_models", {
        role,
        model: pick.model,
      })
      .then((answer) => {
        if (answer.ok === true) {
          const saved = answer.roleModels?.[role];
          setPins((current) => ({ ...current, [role]: typeof saved === "string" ? saved : "" }));
        }
        report(answer, pick.model.trim().length > 0 ? `${label} model saved` : `${label} model cleared`);
      })
      .catch(() => setStatus("that did not save"));
  }

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Model roles</h2>
      </header>
      {status !== null ? <p className="panel__status" role="status">{status}</p> : null}

      <div className="panel__form">
        <span className="panel__sub">Thinking effort</span>
        <EffortPicker effort={effort} onPick={pickEffort} />
      </div>

      <ModelPickField
        client={client}
        label="Fallback"
        hint="Tried once when a request to the main model fails, on the same provider or another saved one."
        pick={fallback}
        accounts={accounts}
        activeProvider={activeProvider}
        placeholder="Pick or type a model id; empty for none"
        onChange={setFallback}
        onSave={saveFallback}
      />

      {ROLES.map(({ role, label, hint }) => (
        <ModelPickField
          key={role}
          client={client}
          label={label}
          hint={hint}
          pick={{ provider: "", model: pins[role] ?? "" }}
          activeProvider={activeProvider}
          placeholder="Pick or type a model id; empty means inherit"
          onChange={(pick) => setPins((current) => ({ ...current, [role]: pick.model }))}
          onSave={(pick) => savePin(role, label, pick)}
        />
      ))}

      {HELPERS.map(({ slot, label, hint }) => (
        <ModelPickField
          key={slot}
          client={client}
          label={label}
          hint={hint}
          pick={helpers[slot] ?? { provider: "", model: "" }}
          accounts={accounts}
          activeProvider={activeProvider}
          placeholder="Pick or type a model id; empty means the main model does this"
          onChange={(pick) => setHelpers((current) => ({ ...current, [slot]: pick }))}
          onSave={(pick) => saveHelper(slot, label, pick)}
        />
      ))}
    </section>
  );
}

export default ModelRolesPanel;
